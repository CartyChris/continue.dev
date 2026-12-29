// A small DOM for booting the app in node:test. Not a browser: no layout, no
// CSS cascade, no script execution on insertion. Anything unsupported should
// throw rather than quietly do nothing.

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const words = (text) => new Set(text.split(" "));
const VOID = words(
  "area base br col embed hr img input link meta source track wbr",
);
const RAW = words("script style textarea title");
const HEAD_ONLY = words("base link meta script style title");
const BLOCK = words(
  "address article aside blockquote body details dialog div dl fieldset " +
    "figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr main menu nav " +
    "ol p pre section table ul",
);
const SCOPE = words("table td th tbody thead tfoot tr li dd dt button select");
// Start tag -> open elements it closes, and where to stop looking for them.
const IMPLIED_END = {
  li: ["li", "ul ol menu"],
  dt: ["dt dd", "dl"],
  dd: ["dt dd", "dl"],
  option: ["option", "select"],
  optgroup: ["option optgroup", "select"],
  tr: ["tr", "table"],
  td: ["td th", "tr"],
  th: ["td th", "tr"],
  tbody: ["thead tbody tfoot", "table"],
  tfoot: ["thead tbody tfoot", "table"],
  button: ["button", "body"],
  a: ["a", "body td"],
};
const COMMENT_OPEN = "<!" + "--";
const COMMENT_CLOSE = "--" + ">";
const NAMED = new Map(
  Object.entries({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
  }),
);

const fail = (name, message) => new DOMException(message, name);

/* ---------- parsing and serialising ---------- */

function decodeEntities(text) {
  return text.replace(
    /&(?:#x([\da-f]+)|#(\d+)|([a-z]\w*));/gi,
    (whole, hex, dec, name) => {
      if (name) return NAMED.get(name) ?? whole;
      const code = parseInt(hex ?? dec, hex ? 16 : 10);
      return code && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    },
  );
}

const escapeText = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("\u00a0", "&nbsp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const escapeAttribute = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("\u00a0", "&nbsp;")
    .replaceAll('"', "&quot;");

function serialize(node) {
  if (node.nodeType === 3) {
    const raw = ["script", "style"].includes(node.parentNode?.localName);
    return raw ? node.data : escapeText(node.data);
  }
  if (node.nodeType === 8) return COMMENT_OPEN + node.data + COMMENT_CLOSE;
  let out = `<${node.localName}`;
  for (const [name, value] of node._attrs)
    out += ` ${name}="${escapeAttribute(value)}"`;
  if (VOID.has(node.localName)) return `${out}>`;
  return `${out}>${node.innerHTML}</${node.localName}>`;
}

/** Yields {type: "text"|"comment"|"start"|"end", ...} tokens. */
function* tokenize(html, rawTag) {
  const tagStart = /<(\/?)([a-z][^\s/>]*)/iy;
  const attribute =
    /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;
  let pos = 0;
  let raw = rawTag;
  while (pos < html.length) {
    if (raw) {
      const close = new RegExp(`</${raw}(?=[\\s/>])`, "gi");
      close.lastIndex = pos;
      const end = close.exec(html)?.index ?? html.length;
      const text = html.slice(pos, end);
      const isCode = raw === "script" || raw === "style";
      if (text)
        yield {
          type: "text",
          data: isCode ? text : decodeEntities(text),
          offset: pos,
        };
      pos = end;
      raw = null;
      continue;
    }
    if (html.startsWith(COMMENT_OPEN, pos)) {
      const found = html.indexOf(COMMENT_CLOSE, pos + 4);
      const end = found < 0 ? html.length : found;
      yield { type: "comment", data: html.slice(pos + 4, end) };
      pos = end + 3;
      continue;
    }
    if (/<[!?]/y.test(html.slice(pos, pos + 2))) {
      const end = html.indexOf(">", pos); // doctype and bogus comments
      pos = end < 0 ? html.length : end + 1;
      continue;
    }
    tagStart.lastIndex = pos;
    const tag = tagStart.exec(html);
    if (!tag) {
      const next = html.indexOf("<", pos + 1);
      const end = next < 0 ? html.length : next;
      yield { type: "text", data: decodeEntities(html.slice(pos, end)) };
      pos = end;
      continue;
    }
    pos = tagStart.lastIndex;
    const attrs = [];
    for (;;) {
      attribute.lastIndex = pos;
      const match = attribute.exec(html);
      if (!match) break;
      pos = attribute.lastIndex;
      const value = match[2] ?? match[3] ?? match[4] ?? "";
      attrs.push([match[1], decodeEntities(value)]);
    }
    const end = html.indexOf(">", pos);
    if (end < 0) return;
    const selfClosing = html[end - 1] === "/";
    pos = end + 1;
    const name = tag[2];
    if (tag[1]) {
      yield { type: "end", name };
      continue;
    }
    if (RAW.has(name.toLowerCase()) && !selfClosing) raw = name.toLowerCase();
    yield { type: "start", name, attrs, selfClosing };
  }
}

const inSvg = (node) =>
  node.namespaceURI === SVG_NS && node.localName !== "foreignObject";

function closeImplied(stack, name) {
  const popTo = (targets, limits) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (targets.has(stack[i].localName)) return void (stack.length = i);
      if (limits.has(stack[i].localName)) return;
    }
  };
  if (BLOCK.has(name)) popTo(words("p"), SCOPE);
  if (Object.hasOwn(IMPLIED_END, name))
    popTo(...IMPLIED_END[name].map((list) => words(list)));
}

function closeTag(stack, name) {
  const ends = (el) => el.localName?.toLowerCase() === name.toLowerCase();
  const special = BLOCK.has(name) || SCOPE.has(name);
  for (let i = stack.length - 1; i > 0; i--) {
    if (ends(stack[i])) return void (stack.length = i);
    const barrier =
      BLOCK.has(stack[i].localName) || SCOPE.has(stack[i].localName);
    if (barrier && !special) return;
  }
}

/** Parses `html` into `root`. In document mode `shell` = {html, head, body}. */
function parseInto(root, html, document, shell) {
  const context = shell ? null : root.localName;
  const stack = [shell ? shell.head : root];
  const current = () => stack.at(-1);
  let bodyStarted = !shell;
  const startBody = () => {
    if (!bodyStarted) stack.splice(0, stack.length, shell.body);
    bodyStarted = true;
  };
  for (const token of tokenize(html, RAW.has(context) ? context : null)) {
    if (token.type === "text") {
      if (stack.length === 1 && !bodyStarted && token.data.trim()) startBody();
      let data = token.data;
      const parent = current();
      if (parent.localName === "textarea" && !parent.firstChild)
        data = data.replace(/^\r?\n/, "");
      if (token.offset !== undefined) parent.sourceOffset = token.offset;
      if (data) parent.appendChild(document.createTextNode(data));
      continue;
    }
    if (token.type === "comment") {
      current().appendChild(new Comment(document, token.data));
      continue;
    }
    const lower = token.name.toLowerCase();
    if (token.type === "end") {
      if (shell && lower === "head") startBody();
      else if (!shell || !["html", "body"].includes(lower))
        closeTag(stack, token.name);
      continue;
    }
    if (shell && ["html", "head", "body"].includes(lower)) {
      if (lower === "body") startBody();
      for (const [name, value] of token.attrs)
        if (!shell[lower].hasAttribute(name))
          shell[lower].setAttribute(name, value);
      continue;
    }
    if (stack.length === 1 && !HEAD_ONLY.has(lower)) startBody();
    const svg = lower === "svg" || inSvg(current());
    if (!svg) closeImplied(stack, lower);
    if (lower === "tr" && current().localName === "table") {
      const tbody = document.createElement("tbody");
      current().appendChild(tbody);
      stack.push(tbody);
    }
    const el = svg
      ? document.createElementNS(SVG_NS, token.name)
      : document.createElement(token.name);
    for (const [name, value] of token.attrs)
      if (!el.hasAttribute(name)) el.setAttribute(name, value);
    current().appendChild(el);
    if (!VOID.has(lower) && !(svg && token.selfClosing)) stack.push(el);
  }
}

/* ---------- events ---------- */

export class Event {
  constructor(type, init = {}) {
    if (type === undefined) throw new TypeError("Event needs a type");
    this.type = String(type);
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.composed = !!init.composed;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this.eventPhase = 0;
    this.isTrusted = false;
    this.timeStamp = performance.now();
    this._path = [];
  }
  preventDefault() {
    if (this.cancelable && !this._passive) this.defaultPrevented = true;
  }
  stopPropagation() {
    this._stopped = true;
  }
  stopImmediatePropagation() {
    this._stopped = this._stoppedNow = true;
  }
  composedPath() {
    return this._path.map((target) => target._self);
  }
}

/** Event subclass whose init dictionary has the given fields and defaults. */
const eventClass = (Base, defaults) =>
  class extends Base {
    constructor(type, init = {}) {
      super(type, init);
      for (const [name, value] of Object.entries(defaults))
        this[name] = init[name] ?? value;
    }
  };
const MODIFIERS = {
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
};
const CustomEvent = eventClass(Event, { detail: null });
const MessageEvent = eventClass(Event, {
  data: null,
  origin: "",
  source: null,
});
const ErrorEvent = eventClass(Event, { message: "", error: null });
const FocusEvent = eventClass(Event, { relatedTarget: null });
const InputEvent = eventClass(Event, {
  data: null,
  inputType: "",
  isComposing: false,
});
const KeyboardEvent = eventClass(Event, {
  key: "",
  code: "",
  keyCode: 0,
  repeat: false,
  isComposing: false,
  ...MODIFIERS,
});
const MouseEvent = eventClass(Event, {
  clientX: 0,
  clientY: 0,
  button: 0,
  buttons: 0,
  detail: 0,
  relatedTarget: null,
  ...MODIFIERS,
});
const PointerEvent = eventClass(MouseEvent, {
  pointerId: 0,
  pointerType: "",
  isPrimary: false,
});
const TouchEvent = eventClass(Event, {
  touches: [],
  targetTouches: [],
  changedTouches: [],
  ...MODIFIERS,
});

export class EventTarget {
  _listeners = [];
  /** What handlers see as `this` and `currentTarget`. */
  get _self() {
    return this;
  }
  /** Next target up the propagation path. */
  get _eventParent() {
    return null;
  }
  addEventListener(type, callback, options) {
    if (!callback) return;
    const o = typeof options === "object" && options ? options : {};
    const capture = typeof options === "boolean" ? options : !!o.capture;
    if (o.signal?.aborted) return;
    if (this._find(type, callback, capture)) return;
    const { once, passive, signal } = o;
    this._listeners.push({ type, callback, capture, once, passive });
    signal?.addEventListener("abort", () =>
      this.removeEventListener(type, callback, capture),
    );
  }
  removeEventListener(type, callback, options) {
    const capture = typeof options === "boolean" ? options : !!options?.capture;
    const listener = this._find(type, callback, capture);
    if (!listener) return;
    listener.removed = true;
    this._listeners = this._listeners.filter((l) => l !== listener);
  }
  _find(type, callback, capture) {
    return this._listeners.find(
      (l) =>
        l.type === type && l.callback === callback && l.capture === capture,
    );
  }
  dispatchEvent(event) {
    event.target = this._self;
    event._stopped = event._stoppedNow = false;
    event._path = [];
    for (let t = this; t; t = t._eventParent) event._path.push(t);
    const undo = this._beforeClick?.(event);
    const outer = event._path.slice(1);
    for (const t of outer.toReversed()) t._invoke(event, 1, [true]);
    this._invoke(event, 2, [true, false]);
    if (event.bubbles) for (const t of outer) t._invoke(event, 3, [false]);
    event.eventPhase = 0;
    event.currentTarget = null;
    undo?.();
    return !event.defaultPrevented;
  }
  _invoke(event, phase, captures) {
    const self = this._self;
    event.eventPhase = phase;
    const run = (fn, receiver) => {
      event.currentTarget = self;
      try {
        return fn.call(receiver, event);
      } catch (error) {
        this._report(error);
      }
    };
    for (const capture of captures) {
      if (event._stopped) return;
      for (const l of this._listeners.slice()) {
        if (event._stoppedNow) return;
        if (l.removed || l.type !== event.type || l.capture !== capture)
          continue;
        if (l.once) this.removeEventListener(l.type, l.callback, capture);
        event._passive = l.passive;
        if (typeof l.callback === "function") run(l.callback, self);
        else run((e) => l.callback.handleEvent(e));
        event._passive = false;
      }
      const handler = self[`on${event.type}`];
      if (!capture && !event._stoppedNow && typeof handler === "function")
        if (run(handler, self) === false) event.preventDefault();
    }
  }
  _report(error) {
    throw error;
  }
}

/* ---------- nodes ---------- */

const isIndex = (key) => typeof key === "string" && /^\d+$/.test(key);

/** Array-like view of `list()`; live when `list` recomputes. */
function collection(proto, list) {
  return new Proxy(Object.create(proto), {
    get: (target, key, receiver) =>
      isIndex(key) ? list()[key] : Reflect.get(target, key, receiver),
    has: (target, key) =>
      isIndex(key) ? key < list().length : Reflect.has(target, key),
    getPrototypeOf: () => proto,
    ownKeys: () => Object.keys(list()),
    getOwnPropertyDescriptor: (_, key) =>
      isIndex(key) && key < list().length
        ? { value: list()[key], enumerable: true, configurable: true }
        : undefined,
  });
}
// `length` needs the list, so each collection's prototype chain carries it.
const collectionFactory = (base) => (list) =>
  collection(
    Object.create(base, {
      length: { get: () => list().length },
      item: { value: (index) => list()[index] ?? null },
      [Symbol.iterator]: {
        *value() {
          for (let i = 0; i < list().length; i++) yield list()[i];
        },
      },
    }),
    list,
  );
class HTMLCollection {}
class NodeList {
  forEach(callback, receiver) {
    for (let i = 0; i < this.length; i++)
      callback.call(receiver, this[i], i, this);
  }
  *entries() {
    for (let i = 0; i < this.length; i++) yield [i, this[i]];
  }
  *keys() {
    for (let i = 0; i < this.length; i++) yield i;
  }
  values() {
    return this[Symbol.iterator]();
  }
}
const nodeList = collectionFactory(NodeList.prototype);
const htmlCollection = collectionFactory(HTMLCollection.prototype);

/** A failed assertion prints what is enumerable. Through its links a node
    leads to the whole page, and comparing that text takes gigabytes. */
const hide = (object, ...names) => {
  for (const name of names)
    Object.defineProperty(object, name, { enumerable: false });
};
let nodeCount = 0;

class Node extends EventTarget {
  _kids = [];
  _number = (nodeCount += 1); // tells nodes apart in deepEqual
  parentNode = null;
  constructor(document, nodeType) {
    super();
    this.ownerDocument = document;
    this.nodeType = nodeType;
    hide(this, "_listeners", "_kids", "parentNode", "ownerDocument");
  }
  _report(error) {
    (this.ownerDocument ?? this).defaultView._reportError(error);
  }
  get _eventParent() {
    return this.parentNode;
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }
  get childNodes() {
    return nodeList(() => this._kids);
  }
  get firstChild() {
    return this._kids[0] ?? null;
  }
  get lastChild() {
    return this._kids.at(-1) ?? null;
  }
  _sibling(step, list = this.parentNode?._kids) {
    return list?.[list.indexOf(this) + step] ?? null;
  }
  get nextSibling() {
    return this._sibling(1);
  }
  get previousSibling() {
    return this._sibling(-1);
  }
  get _elements() {
    return this._kids.filter((n) => n.nodeType === 1);
  }
  get children() {
    return htmlCollection(() => this._elements);
  }
  get childElementCount() {
    return this._elements.length;
  }
  get firstElementChild() {
    return this._elements[0] ?? null;
  }
  get lastElementChild() {
    return this._elements.at(-1) ?? null;
  }
  get nextElementSibling() {
    return this._sibling(1, this.parentNode?._elements);
  }
  get previousElementSibling() {
    return this._sibling(-1, this.parentNode?._elements);
  }
  get _root() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node;
  }
  get isConnected() {
    return this._root.nodeType === 9;
  }
  contains(other) {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  *_descendants() {
    for (const kid of this._kids) {
      if (kid.nodeType !== 1) continue;
      yield kid;
      yield* kid._descendants();
    }
  }
  get textContent() {
    return this._kids
      .filter((n) => n.nodeType !== 8)
      .map((n) => n.textContent)
      .join("");
  }
  set textContent(value) {
    this.replaceChildren(
      ...(value == null || value === "" ? [] : [`${value}`]),
    );
  }

  insertBefore(node, reference) {
    if (!(node instanceof Node)) throw new TypeError("Not a Node");
    if (node.contains(this))
      throw fail("HierarchyRequestError", "A node cannot contain itself");
    if (reference && reference.parentNode !== this)
      throw fail("NotFoundError", "The reference node is not a child");
    if (node.nodeType === 11) {
      for (const kid of [...node._kids]) this.insertBefore(kid, reference);
      return node;
    }
    if (node === reference) return node;
    node.remove();
    const at = reference ? this._kids.indexOf(reference) : this._kids.length;
    this._kids.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }
  appendChild(node) {
    return this.insertBefore(node, null);
  }
  removeChild(node) {
    if (node?.parentNode !== this)
      throw fail("NotFoundError", "The node is not a child of this node");
    this._kids.splice(this._kids.indexOf(node), 1);
    node.parentNode = null;
    return node;
  }
  remove() {
    this.parentNode?.removeChild(this);
  }
  _toNode(items) {
    const document = this.ownerDocument ?? this;
    const fragment = document.createDocumentFragment();
    for (const item of items)
      fragment.appendChild(
        item instanceof Node ? item : document.createTextNode(item),
      );
    return fragment;
  }
  append(...items) {
    this.appendChild(this._toNode(items));
  }
  prepend(...items) {
    const fragment = this._toNode(items);
    this.insertBefore(fragment, this.firstChild);
  }
  before(...items) {
    this.parentNode?.insertBefore(this._toNode(items), this);
  }
  after(...items) {
    const { parentNode } = this;
    const next = this.nextSibling;
    const fragment = this._toNode(items);
    parentNode?.insertBefore(fragment, next?.parentNode ? next : null);
  }
  replaceWith(...items) {
    const { parentNode } = this;
    if (!parentNode) return;
    const marker = new Comment(this.ownerDocument, "");
    parentNode.insertBefore(marker, this);
    this.remove();
    parentNode.insertBefore(this._toNode(items), marker);
    marker.remove();
  }
  replaceChildren(...items) {
    const fragment = this._toNode(items);
    for (const kid of [...this._kids]) kid.remove();
    this.appendChild(fragment);
  }
  cloneNode(deep = false) {
    const copy = this._cloneSelf();
    if (deep)
      for (const kid of this._kids) copy.appendChild(kid.cloneNode(true));
    return copy;
  }

  querySelectorAll(selector) {
    const matches = compileSelector(selector);
    const found = [...this._descendants()].filter(matches);
    return nodeList(() => found);
  }
  querySelector(selector) {
    const matches = compileSelector(selector);
    for (const el of this._descendants()) if (matches(el)) return el;
    return null;
  }
}

class Text extends Node {
  constructor(document, data) {
    super(document, 3);
    this.data = String(data);
  }
  get nodeName() {
    return "#text";
  }
  get textContent() {
    return this.data;
  }
  set textContent(value) {
    this.data = String(value ?? "");
  }
  get nodeValue() {
    return this.data;
  }
  set nodeValue(value) {
    this.textContent = value;
  }
  _cloneSelf() {
    return new this.constructor(this.ownerDocument, this.data);
  }
}
class Comment extends Text {
  nodeType = 8;
  get nodeName() {
    return "#comment";
  }
}
class DocumentFragment extends Node {
  constructor(document) {
    super(document, 11);
  }
  _cloneSelf() {
    return new DocumentFragment(this.ownerDocument);
  }
}

/* ---------- selectors ---------- */

const ESCAPE = String.raw`\\[\da-f]{1,6}\s?|\\[^\da-f\n]`;
const NAME_START = String.raw`(?:[a-z_]|[^\x00-\x7f]|${ESCAPE})`;
const NAME = String.raw`(?:--|-?${NAME_START})(?:[\w-]|[^\x00-\x7f]|${ESCAPE})*`;
const SELECTOR_PART = new RegExp(
  String.raw`(?<tag>\*|${NAME})|#(?<id>${NAME})|\.(?<cls>${NAME})|` +
    String.raw`\[\s*(?<attr>${NAME})\s*(?:(?<op>[\^$*]?=)\s*` +
    String.raw`(?:"(?<dq>[^"]*)"|'(?<sq>[^']*)'|(?<bare>${NAME}))\s*)?\]|` +
    String.raw`:not\((?<not>(?:"[^"]*"|'[^']*'|[^()"'])*)\)|:(?<pseudo>[\w-]+)`,
  "iy",
);
const unescapeName = (name) =>
  name?.replace(/\\(?:([\da-f]{1,6})\s?|(.))/gi, (_, hex, char) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : char,
  );
const isDisabled = (el) =>
  words("button input select textarea option optgroup fieldset").has(
    el.localName,
  ) &&
  (el.hasAttribute("disabled") ||
    !!el.parentElement?.closest("fieldset[disabled]"));
const PSEUDO = new Map([
  ["checked", (el) => !!(el.localName === "option" ? el.selected : el.checked)],
  ["disabled", isDisabled],
  ["first-child", (el) => !el.previousElementSibling],
  ["last-child", (el) => !el.nextElementSibling],
]);
const ATTRIBUTE_TEST = {
  "=": (actual, wanted) => actual === wanted,
  "^=": (actual, wanted) => wanted !== "" && actual.startsWith(wanted),
  "$=": (actual, wanted) => wanted !== "" && actual.endsWith(wanted),
  "*=": (actual, wanted) => wanted !== "" && actual.includes(wanted),
};
const selectorCache = new Map();

function compileSelector(source) {
  const text = String(source);
  if (!selectorCache.has(text)) selectorCache.set(text, parseSelector(text));
  return selectorCache.get(text);
}

function parseSelector(source, simpleOnly = false) {
  let pos = 0;
  const bad = () =>
    fail("SyntaxError", `mini-dom: unsupported selector "${source}"`);
  const space = () => {
    const start = pos;
    while (/\s/.test(source[pos] ?? "")) pos++;
    return pos > start;
  };
  const parts = () => {
    const tests = [];
    for (;;) {
      SELECTOR_PART.lastIndex = pos;
      const groups = SELECTOR_PART.exec(source)?.groups;
      if (!groups || (groups.tag && tests.length)) break;
      pos = SELECTOR_PART.lastIndex;
      const test = partTest(groups);
      if (!test) throw bad();
      tests.push(test);
    }
    if (!tests.length) throw bad();
    return (el) => tests.every((test) => test(el));
  };
  const alternatives = [];
  do {
    space();
    let match = parts();
    while (pos < source.length) {
      const spaced = space();
      if (pos >= source.length || source[pos] === ",") break;
      if (simpleOnly) throw bad();
      const symbol = ">+".includes(source[pos]) ? source[pos++] : " ";
      if (symbol === " " && !spaced) throw bad();
      space();
      match = combine(match, symbol, parts());
    }
    alternatives.push(match);
  } while (source[pos++] === ",");
  return (el) => alternatives.some((matches) => matches(el));
}

function partTest(groups) {
  const { tag, id, cls, attr, op, not, pseudo } = groups;
  if (tag === "*") return () => true;
  if (tag) {
    const wanted = unescapeName(tag).toLowerCase();
    return (el) => el.localName.toLowerCase() === wanted;
  }
  if (id) return (el) => el.id === unescapeName(id);
  if (cls) return (el) => el.classList.contains(unescapeName(cls));
  if (attr) {
    const name = unescapeName(attr);
    if (!op) return (el) => el.hasAttribute(name);
    const wanted = groups.dq ?? groups.sq ?? groups.bare;
    const value = unescapeName(wanted);
    return (el) =>
      el.hasAttribute(name) && ATTRIBUTE_TEST[op](el.getAttribute(name), value);
  }
  if (not !== undefined) {
    const inner = parseSelector(not, true);
    return (el) => !inner(el);
  }
  return PSEUDO.get(pseudo.toLowerCase());
}

function combine(left, symbol, right) {
  if (symbol === ">")
    return (el) => right(el) && !!el.parentElement && left(el.parentElement);
  if (symbol === "+")
    return (el) => {
      const previous = el.previousElementSibling;
      return right(el) && !!previous && left(previous);
    };
  return (el) => {
    if (!right(el)) return false;
    for (let up = el.parentElement; up; up = up.parentElement)
      if (left(up)) return true;
    return false;
  };
}

/* ---------- elements ---------- */

const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class DOMTokenList {
  constructor(el) {
    this._el = el;
  }
  get _tokens() {
    return [...new Set(this.value.split(/\s+/).filter(Boolean))];
  }
  set _tokens(tokens) {
    this._el.setAttribute("class", [...new Set(tokens)].join(" "));
  }
  get value() {
    return this._el.getAttribute("class") ?? "";
  }
  set value(value) {
    this._el.setAttribute("class", value);
  }
  get length() {
    return this._tokens.length;
  }
  item(index) {
    return this._tokens[index] ?? null;
  }
  _check(tokens) {
    for (const token of tokens) {
      if (token === "") throw fail("SyntaxError", "Empty class name");
      if (/\s/.test(token))
        throw fail("InvalidCharacterError", `Bad class name "${token}"`);
    }
    return tokens.map(String);
  }
  contains(token) {
    return this._tokens.includes(String(token));
  }
  add(...tokens) {
    this._tokens = [...this._tokens, ...this._check(tokens)];
  }
  remove(...tokens) {
    const gone = this._check(tokens);
    if (this._el.hasAttribute("class"))
      this._tokens = this._tokens.filter((t) => !gone.includes(t));
  }
  toggle(token, force) {
    const on = force === undefined ? !this.contains(token) : !!force;
    this[on ? "add" : "remove"](token);
    return on;
  }
  replace(before, after) {
    this._check([before, after]);
    if (!this.contains(before)) return false;
    this._tokens = this._tokens.map((t) => (t === before ? after : t));
    return true;
  }
  forEach(callback) {
    this._tokens.forEach((token, i) => callback(token, i, this));
  }
  [Symbol.iterator]() {
    return this._tokens.values();
  }
  toString() {
    return this.value;
  }
}

function createDataset(el) {
  const attr = (key) => `data-${kebab(key)}`;
  const known = (key) => typeof key === "string" && el.hasAttribute(attr(key));
  const read = (key) => (known(key) ? el.getAttribute(attr(key)) : undefined);
  return new Proxy(Object.create(null), {
    get: (_, key) => read(key),
    has: (_, key) => known(key),
    set: (_, key, value) => (el.setAttribute(attr(key), value), true),
    deleteProperty: (_, key) => (el.removeAttribute(attr(key)), true),
    ownKeys: () =>
      el
        .getAttributeNames()
        .filter((name) => name.startsWith("data-"))
        .map((name) => camel(name.slice(5))),
    getOwnPropertyDescriptor: (_, key) =>
      known(key)
        ? {
            value: read(key),
            enumerable: true,
            configurable: true,
            writable: true,
          }
        : undefined,
  });
}

function createStyle(el) {
  const read = () => {
    const map = new Map();
    const css = el.getAttribute("style") ?? "";
    for (const part of css.match(/(?:"[^"]*"|'[^']*'|\([^)]*\)|[^;])+/g) ??
      []) {
      const colon = part.indexOf(":");
      const name = part.slice(0, colon).trim();
      const value = part.slice(colon + 1).trim();
      if (colon > 0 && name && value) map.set(cssName(name), value);
    }
    return map;
  };
  const write = (map) =>
    el.setAttribute(
      "style",
      [...map].map(([name, value]) => `${name}: ${value};`).join(" "),
    );
  const cssName = (name) =>
    name.startsWith("--") ? name : kebab(name).replace(/^webkit-/, "-webkit-");
  const api = {
    getPropertyValue: (name) =>
      (read().get(cssName(name)) ?? "").replace(/\s*!important$/, ""),
    getPropertyPriority: (name) =>
      /!important$/.test(read().get(cssName(name))) ? "important" : "",
    setProperty(name, value, priority) {
      const map = read();
      const text = String(value ?? "").trim();
      if (text) map.set(cssName(name), text + (priority ? " !important" : ""));
      else map.delete(cssName(name));
      write(map);
    },
    removeProperty(name) {
      const old = api.getPropertyValue(name);
      api.setProperty(name, "");
      return old;
    },
  };
  return new Proxy(api, {
    get(_, key) {
      if (typeof key !== "string") return undefined;
      if (Object.hasOwn(api, key)) return api[key];
      if (key === "cssText") return el.getAttribute("style") ?? "";
      if (key === "length") return read().size;
      return api.getPropertyValue(key);
    },
    set(_, key, value) {
      if (key === "cssText") el.setAttribute("style", value);
      else api.setProperty(key, value);
      return true;
    },
  });
}

class Element extends Node {
  _attrs = new Map();
  scrollTop = 0;
  scrollLeft = 0;
  constructor(document, localName, namespaceURI) {
    super(document, 1);
    this.localName = localName;
    this.namespaceURI = namespaceURI;
    // Writable, so a test can pretend an element has a size.
    for (const box of ["client", "offset", "scroll"])
      this[`${box}Width`] = this[`${box}Height`] = 0;
  }
  get tagName() {
    const html = this.namespaceURI === HTML_NS;
    return html ? this.localName.toUpperCase() : this.localName;
  }
  get nodeName() {
    return this.tagName;
  }
  _name(name) {
    const text = String(name);
    return this.namespaceURI === HTML_NS ? text.toLowerCase() : text;
  }
  getAttribute(name) {
    return this._attrs.get(this._name(name)) ?? null;
  }
  setAttribute(name, value) {
    if (/^$|[\s/>=]/.test(name))
      throw fail("InvalidCharacterError", `Bad attribute name "${name}"`);
    this._attrs.set(this._name(name), String(value));
  }
  hasAttribute(name) {
    return this._attrs.has(this._name(name));
  }
  removeAttribute(name) {
    this._attrs.delete(this._name(name));
  }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.hasAttribute(name) : !!force;
    if (!on) this.removeAttribute(name);
    else if (!this.hasAttribute(name)) this.setAttribute(name, "");
    return on;
  }
  getAttributeNames() {
    return [...this._attrs.keys()];
  }
  get attributes() {
    return [...this._attrs].map(([name, value]) => ({ name, value }));
  }
  get classList() {
    return new DOMTokenList(this);
  }
  set classList(value) {
    this.className = value;
  }
  get dataset() {
    return createDataset(this);
  }
  get style() {
    return createStyle(this);
  }
  set style(value) {
    this.setAttribute("style", value);
  }
  matches(selector) {
    return compileSelector(selector)(this);
  }
  closest(selector) {
    const matches = compileSelector(selector);
    for (let el = this; el; el = el.parentElement) if (matches(el)) return el;
    return null;
  }

  get innerHTML() {
    return this._kids.map(serialize).join("");
  }
  set innerHTML(html) {
    this.replaceChildren(this._parse(html));
  }
  get outerHTML() {
    return serialize(this);
  }
  _parse(html, context = this) {
    const holder = context.cloneNode();
    parseInto(holder, String(html ?? ""), this.ownerDocument);
    return this._toNode([...holder._kids]);
  }
  _insertAdjacent(where, node) {
    const position = where.toLowerCase();
    if (position === "beforebegin") this.before(node);
    else if (position === "afterbegin") this.prepend(node);
    else if (position === "beforeend") this.append(node);
    else if (position === "afterend") this.after(node);
    else throw fail("SyntaxError", `Bad position "${where}"`);
  }
  insertAdjacentHTML(where, html) {
    const outside = /^(beforebegin|afterend)$/i.test(where);
    const context = outside ? this.parentElement : this;
    if (!context)
      throw fail("NoModificationAllowedError", "The element has no parent");
    this._insertAdjacent(where, this._parse(html, context));
  }
  insertAdjacentElement(where, el) {
    this._insertAdjacent(where, el);
    return el;
  }
  _cloneSelf() {
    const copy = this.ownerDocument.createElementNS(
      this.namespaceURI,
      this.localName,
    );
    copy._attrs = new Map(this._attrs);
    return copy;
  }

  getBoundingClientRect() {
    const zero = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0 };
    return { ...zero, width: 0, height: 0 };
  }
  scrollIntoView() {}
  scrollTo(x, y) {
    const to = typeof x === "object" ? x : { left: x, top: y };
    this.scrollLeft = to.left ?? this.scrollLeft;
    this.scrollTop = to.top ?? this.scrollTop;
  }
  scrollBy(x, y) {
    const by = typeof x === "object" ? x : { left: x, top: y };
    this.scrollLeft += by.left ?? 0;
    this.scrollTop += by.top ?? 0;
  }

  get _focusable() {
    return (
      !isDisabled(this) &&
      (this.hasAttribute("tabindex") ||
        this.hasAttribute("contenteditable") ||
        (this.localName === "a" && this.hasAttribute("href")) ||
        words("button iframe input select summary textarea").has(
          this.localName,
        ))
    );
  }
  get tabIndex() {
    const value = parseInt(this.getAttribute("tabindex"), 10);
    if (!Number.isNaN(value)) return value;
    return this._focusable || isDisabled(this) ? 0 : -1;
  }
  set tabIndex(value) {
    this.setAttribute("tabindex", value);
  }
  focus() {
    const { ownerDocument } = this;
    const old = ownerDocument.activeElement;
    if (!this._focusable || !this.isConnected || old === this) return;
    if (old !== ownerDocument.body) old.blur();
    ownerDocument._active = this;
    this._fireFocus("focus", "focusin", old);
  }
  blur() {
    const { ownerDocument } = this;
    if (ownerDocument.activeElement !== this) return;
    ownerDocument._active = null;
    this._fireFocus("blur", "focusout", null);
  }
  _fireFocus(type, bubblingType, relatedTarget) {
    this.dispatchEvent(new FocusEvent(type, { relatedTarget }));
    this.dispatchEvent(
      new FocusEvent(bubblingType, { relatedTarget, bubbles: true }),
    );
  }

  click() {
    if (isDisabled(this)) return;
    this.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  }
  /** Activation behaviour: runs before dispatch, returns what runs after. */
  _beforeClick(event) {
    if (!(event instanceof MouseEvent) || event.type !== "click") return;
    const el = this.closest("input, button, select, textarea, a, label");
    if (!el || isDisabled(el)) return;
    if (el.localName === "label")
      return () => {
        const { control } = el;
        if (event.defaultPrevented || !control || isDisabled(control)) return;
        control.focus();
        control.click();
      };
    if (!/^(checkbox|radio)$/.test(el.localName === "input" && el.type)) return;
    const before = el.checked;
    const previous = el._radioGroup().find((radio) => radio.checked);
    el.checked = el.type === "radio" || !before;
    return () => {
      if (event.defaultPrevented) {
        el.checked = before;
        if (previous) previous.checked = true;
      } else if (el.checked !== before && el.isConnected) {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    };
  }
}

const reflect = (Class, props, get, set) => {
  for (const prop of props) {
    const [name, attr = name.toLowerCase()] = prop.split(":");
    Object.defineProperty(Class.prototype, name, {
      configurable: true,
      get() {
        return get(this, attr);
      },
      set(value) {
        set(this, attr, value);
      },
    });
  }
};
const setString = (el, attr, value) => el.setAttribute(attr, value);
reflect(
  Element,
  (
    "id className:class title name type lang dir placeholder alt rel target " +
    "download htmlFor:for autocomplete enterKeyHint inputMode accept min max " +
    "step pattern srcdoc sandbox label content"
  ).split(" "),
  (el, attr) => el.getAttribute(attr) ?? "",
  setString,
);
reflect(
  Element,
  ["href", "src"],
  (el, attr) => {
    const value = el.getAttribute(attr);
    if (value === null) return "";
    return URL.canParse(value, el.ownerDocument.URL)
      ? new URL(value, el.ownerDocument.URL).href
      : value;
  },
  setString,
);
reflect(
  Element,
  "hidden disabled open multiple required readOnly autofocus".split(" "),
  (el, attr) => el.hasAttribute(attr),
  (el, attr, value) => el.toggleAttribute(attr, !!value),
);
reflect(
  Element,
  (
    "role ariaLabel:aria-label ariaHidden:aria-hidden ariaLive:aria-live " +
    "ariaExpanded:aria-expanded ariaSelected:aria-selected " +
    "ariaPressed:aria-pressed ariaChecked:aria-checked " +
    "ariaCurrent:aria-current ariaDisabled:aria-disabled ariaBusy:aria-busy"
  ).split(" "),
  (el, attr) => el.getAttribute(attr),
  (el, attr, value) =>
    value == null ? el.removeAttribute(attr) : el.setAttribute(attr, value),
);

class HTMLElement extends Element {}

/* ---------- form controls and special elements ---------- */

class HTMLButtonElement extends HTMLElement {
  get type() {
    return this.getAttribute("type") ?? "submit";
  }
  set type(value) {
    this.setAttribute("type", value);
  }
  get value() {
    return this.getAttribute("value") ?? "";
  }
  set value(value) {
    this.setAttribute("value", value);
  }
}

class HTMLLabelElement extends HTMLElement {
  get control() {
    const id = this.getAttribute("for");
    if (id !== null) return this.ownerDocument.getElementById(id);
    return this.querySelector("input, select, textarea, button");
  }
}

/** Shared text editing for <input> and <textarea>. */
class TextControl extends HTMLElement {
  _value = null;
  _start = 0;
  _end = 0;
  get value() {
    return this._value ?? this._defaultValue;
  }
  set value(value) {
    const text = this._sanitize(value === null ? "" : String(value));
    if (text !== this.value) this._start = this._end = text.length;
    this._value = text;
  }
  _sanitize(text) {
    return text;
  }
  get selectionStart() {
    return Math.min(this._start, this.value.length);
  }
  set selectionStart(value) {
    this.setSelectionRange(value, Math.max(value, this.selectionEnd));
  }
  get selectionEnd() {
    return Math.min(this._end, this.value.length);
  }
  set selectionEnd(value) {
    this.setSelectionRange(Math.min(this.selectionStart, value), value);
  }
  setSelectionRange(start, end) {
    this._end = Math.min(Math.max(end, 0), this.value.length);
    this._start = Math.min(Math.max(start, 0), this._end);
  }
  select() {
    this.setSelectionRange(0, this.value.length);
  }
  setRangeText(text, start, end, mode = "preserve") {
    const from = start ?? this.selectionStart;
    const to = end ?? this.selectionEnd;
    if (from > to) throw fail("IndexSizeError", "start is after end");
    const { value, selectionStart, selectionEnd } = this;
    const after = from + text.length;
    this._value = value.slice(0, from) + text + value.slice(to);
    // An edge inside the replaced range snaps to that range's new boundary.
    const move = (edge, inside) => {
      if (edge > to) return edge + after - to;
      return edge > from ? inside : edge;
    };
    if (mode === "select") this.setSelectionRange(from, after);
    else if (mode === "start") this.setSelectionRange(from, from);
    else if (mode === "end") this.setSelectionRange(after, after);
    else
      this.setSelectionRange(
        move(selectionStart, from),
        move(selectionEnd, after),
      );
  }
  _cloneSelf() {
    const copy = super._cloneSelf();
    copy._value = this._value;
    copy._checked = this._checked;
    return copy;
  }
}

class HTMLTextAreaElement extends TextControl {
  get type() {
    return "textarea";
  }
  get _defaultValue() {
    return this.textContent;
  }
}

class HTMLInputElement extends TextControl {
  _checked = null;
  _files = null;
  get type() {
    return (this.getAttribute("type") || "text").toLowerCase();
  }
  set type(value) {
    this.setAttribute("type", value);
  }
  get _defaultValue() {
    const value = this.getAttribute("value");
    const toggle = /^(checkbox|radio)$/.test(this.type);
    return value === null ? (toggle ? "on" : "") : this._sanitize(value);
  }
  get value() {
    return this.type === "file" ? "" : super.value;
  }
  set value(value) {
    if (this.type === "file") {
      if (value) throw fail("InvalidStateError", "Cannot set a file path");
      this._files = null;
    } else if (/^(checkbox|radio)$/.test(this.type)) {
      this.setAttribute("value", value);
    } else super.value = value;
  }
  _sanitize(text) {
    if (!/^(number|range)$/.test(this.type)) return text.replace(/[\r\n]/g, "");
    return text.trim() && Number.isFinite(Number(text)) ? text.trim() : "";
  }
  get valueAsNumber() {
    return this.value === "" ? NaN : Number(this.value);
  }
  get files() {
    if (this.type !== "file") return null;
    return this._files ?? htmlCollection(() => []);
  }
  set files(files) {
    this._files = files;
  }
  get checked() {
    return this._checked ?? this.hasAttribute("checked");
  }
  set checked(value) {
    this._checked = !!value;
    if (value) for (const radio of this._radioGroup()) radio._checked = false;
  }
  /** The other radios that share this one's name and form. */
  _radioGroup() {
    if (this.type !== "radio" || !this.name) return [];
    const form = this.closest("form");
    return [...this._root._descendants()].filter(
      (el) =>
        el !== this &&
        el.localName === "input" &&
        el.type === "radio" &&
        el.name === this.name &&
        el.closest("form") === form,
    );
  }
}

class HTMLOptionElement extends HTMLElement {
  _selected = null;
  get text() {
    return this.textContent.trim().replace(/\s+/g, " ");
  }
  get value() {
    return this.getAttribute("value") ?? this.text;
  }
  set value(value) {
    this.setAttribute("value", value);
  }
  get selected() {
    const select = this.closest("select");
    if (select) return select._selection().includes(this);
    return this._selected ?? this.hasAttribute("selected");
  }
  set selected(value) {
    const select = this.closest("select");
    if (value && select && !select.multiple) select._choose(this);
    else this._selected = !!value;
  }
}

class HTMLSelectElement extends HTMLElement {
  _cleared = []; // the options that were present when nothing was selected
  get type() {
    return this.multiple ? "select-multiple" : "select-one";
  }
  get _options() {
    return [...this._descendants()].filter((el) => el.localName === "option");
  }
  get options() {
    return htmlCollection(() => this._options);
  }
  _selection() {
    const options = this._options;
    const chosen = options.filter(
      (o) => o._selected ?? o.hasAttribute("selected"),
    );
    if (this.multiple) return chosen;
    if (chosen.length) return chosen.slice(-1);
    const cleared =
      options.length === this._cleared.length &&
      options.every((o, i) => o === this._cleared[i]);
    const first = options.find((o) => !isDisabled(o));
    return cleared || !first ? [] : [first];
  }
  _choose(option) {
    const options = this._options;
    for (const o of options) o._selected = o === option;
    this._cleared = option ? [] : options;
  }
  get selectedOptions() {
    return htmlCollection(() => this._selection());
  }
  get selectedIndex() {
    return this._options.indexOf(this._selection()[0]);
  }
  set selectedIndex(index) {
    this._choose(this._options[index]);
  }
  get value() {
    return this._selection()[0]?.value ?? "";
  }
  set value(value) {
    this._choose(this._options.find((o) => o.value === String(value)));
  }
}

class HTMLDialogElement extends HTMLElement {
  returnValue = "";
  show() {
    this.open = true;
  }
  showModal() {
    if (this.open || !this.isConnected)
      throw fail("InvalidStateError", "Dialog is already open or detached");
    this._focusBefore = this.ownerDocument.activeElement;
    this.open = true;
    const inside = [...this._descendants()].filter((el) => el._focusable);
    (inside.find((el) => el.autofocus) ?? inside[0])?.focus();
  }
  close(returnValue) {
    if (!this.open) return;
    this.open = false;
    if (returnValue !== undefined) this.returnValue = String(returnValue);
    this._focusBefore?.focus();
    this._focusBefore = null;
    // Browsers queue this event, so code after close() runs first.
    this.ownerDocument.defaultView.setTimeout(() =>
      this.dispatchEvent(new Event("close")),
    );
  }
}

class HTMLCanvasElement extends HTMLElement {
  getContext() {
    this._context ??= new Proxy(
      {
        canvas: this,
        measureText: () => ({ width: 0 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      },
      { get: (target, key) => (key in target ? target[key] : () => {}) },
    );
    return this._context;
  }
}

class HTMLIFrameElement extends HTMLElement {
  contentDocument = null;
  contentWindow = {
    sent: [],
    postMessage(data, targetOrigin) {
      this.sent.push({ data: structuredClone(data), targetOrigin });
    },
  };
}

const ELEMENT_CLASS = new Map(
  Object.entries({
    button: HTMLButtonElement,
    canvas: HTMLCanvasElement,
    dialog: HTMLDialogElement,
    iframe: HTMLIFrameElement,
    input: HTMLInputElement,
    label: HTMLLabelElement,
    option: HTMLOptionElement,
    select: HTMLSelectElement,
    textarea: HTMLTextAreaElement,
  }),
);

/* ---------- document ---------- */

class Document extends Node {
  _active = null;
  visibilityState = "visible";
  hidden = false;
  readyState = "complete";
  constructor(window, url) {
    super(null, 9);
    this.defaultView = window;
    hide(this, "defaultView");
    this.URL = url;
  }
  get nodeName() {
    return "#document";
  }
  get _eventParent() {
    return this.defaultView._target;
  }
  get documentElement() {
    return this.firstElementChild;
  }
  get head() {
    return this.documentElement._elements.find((e) => e.localName === "head");
  }
  get body() {
    return this.documentElement._elements.find((e) => e.localName === "body");
  }
  get title() {
    return this.querySelector("title")?.textContent.trim() ?? "";
  }
  set title(value) {
    const title =
      this.querySelector("title") ??
      this.head.appendChild(this.createElement("title"));
    title.textContent = value;
  }
  get activeElement() {
    return this._active?.isConnected ? this._active : this.body;
  }
  createElement(name) {
    return this.createElementNS(HTML_NS, String(name).toLowerCase());
  }
  createElementNS(namespace, name) {
    if (!/^[a-z][^\s/>]*$/i.test(name))
      throw fail("InvalidCharacterError", `Bad tag name "${name}"`);
    const Class =
      namespace === HTML_NS
        ? (ELEMENT_CLASS.get(name) ?? HTMLElement)
        : Element;
    return new Class(this, name, namespace);
  }
  createTextNode(data) {
    return new Text(this, data);
  }
  createDocumentFragment() {
    return new DocumentFragment(this);
  }
  getElementById(id) {
    for (const el of this._descendants())
      if (el.getAttribute("id") === String(id)) return el;
    return null;
  }
  execCommand() {
    return false;
  }
}

/* ---------- window ---------- */

class Storage {
  #items;
  #quota;
  constructor(seed = {}, quota = Infinity) {
    this.#items = new Map(
      Object.entries(seed).map(([key, value]) => [key, String(value)]),
    );
    this.#quota = quota;
  }
  get length() {
    return this.#items.size;
  }
  key(index) {
    return [...this.#items.keys()][index] ?? null;
  }
  getItem(key) {
    return this.#items.get(String(key)) ?? null;
  }
  setItem(key, value) {
    const next = new Map(this.#items).set(String(key), String(value));
    let size = 0;
    for (const [k, v] of next) size += k.length + v.length;
    if (size > this.#quota)
      throw fail("QuotaExceededError", "The quota has been exceeded.");
    this.#items = next;
  }
  removeItem(key) {
    this.#items.delete(String(key));
  }
  clear() {
    this.#items.clear();
  }
}

/** Adds `storage.key` property access, as browsers have. */
function createStorage(seed, quota) {
  const store = new Storage(seed, quota);
  const isKey = (key) =>
    typeof key === "string" &&
    !(key in Storage.prototype) &&
    store.getItem(key) !== null;
  return new Proxy(store, {
    get(_, key) {
      if (isKey(key)) return store.getItem(key);
      const value = store[key];
      return typeof value === "function" ? value.bind(store) : value;
    },
    set: (_, key, value) => (store.setItem(key, value), true),
    has: (_, key) => isKey(key) || key in store,
    deleteProperty: (_, key) => (store.removeItem(key), true),
    ownKeys: () =>
      Array.from({ length: store.length }, (_, index) => store.key(index)),
    getOwnPropertyDescriptor: (_, key) =>
      typeof key === "string" && store.getItem(key) !== null
        ? { value: store.getItem(key), enumerable: true, configurable: true }
        : undefined,
  });
}

function createLocation(url, window) {
  const parsed = new URL(url);
  const location = {
    toString: () => parsed.href,
    get hash() {
      return parsed.hash;
    },
    set hash(value) {
      const before = parsed.hash;
      parsed.hash = value;
      if (parsed.hash !== before)
        window.setTimeout(() => window.dispatchEvent(new Event("hashchange")));
    },
  };
  for (const name of "href origin pathname search protocol host hostname".split(
    " ",
  ))
    Object.defineProperty(location, name, {
      enumerable: true,
      get: () => parsed[name],
    });
  return location;
}

function createTimers(report) {
  const pending = new Map();
  let nextId = 1;
  let closed = false;
  const start =
    (hostTimer, repeat) =>
    (callback, ms, ...args) => {
      if (typeof callback !== "function")
        throw new TypeError("Timer callback must be a function");
      const id = nextId++;
      if (closed) return id;
      const run = () => {
        if (!repeat) pending.delete(id);
        try {
          callback(...args);
        } catch (error) {
          report(error);
        }
      };
      pending.set(id, hostTimer(run, ms));
      return id;
    };
  const clear = (id) => {
    clearTimeout(pending.get(id));
    pending.delete(id);
  };
  const setPageTimeout = start(setTimeout, false);
  return {
    setTimeout: setPageTimeout,
    setInterval: start(setInterval, true),
    clearTimeout: clear,
    clearInterval: clear,
    requestAnimationFrame: (callback) =>
      setPageTimeout(() => callback(performance.now()), 0),
    cancelAnimationFrame: clear,
    queueMicrotask: (callback) =>
      queueMicrotask(() => {
        try {
          callback();
        } catch (error) {
          report(error);
        }
      }),
    /** Stops every page timer; later ones never fire. */
    close() {
      closed = true;
      for (const id of [...pending.keys()]) clear(id);
    },
  };
}

function createFileReader(report) {
  return class FileReader extends EventTarget {
    result = null;
    error = null;
    readyState = 0;
    _report(error) {
      report(error);
    }
    async _read(blob, convert) {
      if (!(blob instanceof Blob)) throw new TypeError("Not a Blob");
      this.readyState = 1;
      this.result = null;
      let outcome = "load";
      try {
        this.result = convert(await blob.arrayBuffer());
      } catch (error) {
        this.error = error;
        outcome = "error";
      }
      this.readyState = 2;
      this.dispatchEvent(new Event(outcome));
      this.dispatchEvent(new Event("loadend"));
    }
    readAsText(blob) {
      this._read(blob, (buffer) => new TextDecoder().decode(buffer));
    }
    readAsArrayBuffer(blob) {
      this._read(blob, (buffer) => buffer);
    }
    readAsDataURL(blob) {
      const type = blob.type || "application/octet-stream";
      this._read(
        blob,
        (buffer) =>
          `data:${type};base64,${Buffer.from(buffer).toString("base64")}`,
      );
    }
  };
}

class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const HOST_GLOBALS =
  "AbortController AbortSignal Blob DOMException File Headers ReadableStream " +
  "Request Response TextDecoder TextEncoder atob btoa console crypto " +
  "performance structuredClone CompressionStream DecompressionStream " +
  "URLSearchParams";
const DOM_CLASSES = {
  Comment,
  CustomEvent,
  Document,
  DocumentFragment,
  Element,
  ErrorEvent,
  Event,
  EventTarget,
  FocusEvent,
  HTMLButtonElement,
  HTMLCanvasElement,
  HTMLDialogElement,
  HTMLElement,
  HTMLIFrameElement,
  HTMLInputElement,
  HTMLLabelElement,
  HTMLOptionElement,
  HTMLSelectElement,
  HTMLTextAreaElement,
  InputEvent,
  KeyboardEvent,
  MessageEvent,
  MouseEvent,
  Node,
  PointerEvent,
  Storage,
  Text,
  TouchEvent,
};

/**
 * options: url, localStorage (seed), quota (chars), media ({query: bool}),
 * fetch, answers (queue for confirm/prompt, or {confirm, prompt}),
 * onError(error) for errors thrown by handlers and timers (default: throw).
 */
export function createWindow(html, options = {}) {
  const window = { ...DOM_CLASSES };
  for (const name of HOST_GLOBALS.split(" ")) window[name] = globalThis[name];

  const target = new (class extends EventTarget {
    get _self() {
      return window.window; // boot.mjs swaps in the vm global
    }
    _report(error) {
      window._reportError(error);
    }
  })();
  let reporting = false;
  const report = (error) => {
    if (!reporting) {
      reporting = true;
      const message = String(error?.message ?? error);
      target.dispatchEvent(new ErrorEvent("error", { error, message }));
      reporting = false;
    }
    if (!options.onError) throw error;
    options.onError(error);
  };
  Object.defineProperties(window, {
    _target: { value: target },
    _reportError: { value: report },
  });
  for (const name of [
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
  ])
    window[name] = target[name].bind(target);
  for (const name of ["window", "self", "parent", "top"]) window[name] = window;

  Object.assign(window, createTimers(report), {
    location: createLocation(
      options.url ?? "https://forgepilot.test/forgepilot-local/index.html",
      window,
    ),
    localStorage: createStorage(options.localStorage, options.quota),
    sessionStorage: createStorage({}, options.quota),
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 1,
    scrollTo() {},
    getComputedStyle: (el) => el.style,
    FileReader: createFileReader(report),
    MutationObserver: ObserverStub,
    ResizeObserver: ObserverStub,
    IntersectionObserver: ObserverStub,
    fetch:
      options.fetch ??
      (async () => Promise.reject(new TypeError("Failed to fetch"))),
    visualViewport: Object.assign(new EventTarget(), {
      width: 390,
      height: 844,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
    }),
    navigator: {
      userAgent: "mini-dom",
      language: "en-US",
      onLine: true,
      vibrate: () => true,
      clipboard: {
        text: "",
        async writeText(text) {
          this.text = String(text);
        },
      },
    },
  });
  window.visualViewport._report = report;

  const queries = new Map();
  window.matchMedia = (media) => {
    if (!queries.has(media)) {
      const matches = !!options.media?.[media];
      const query = Object.assign(new EventTarget(), { media, matches });
      query._report = report;
      queries.set(media, query);
    }
    return queries.get(media);
  };

  window.dialogs = [];
  const ask = (type, fallback) => (message, initial) => {
    const { answers } = options;
    window.dialogs.push({ type, message, initial });
    if (type === "alert") return undefined;
    const answer = Array.isArray(answers) ? answers.shift() : answers?.[type];
    return answer ?? fallback;
  };
  window.alert = ask("alert");
  window.confirm = ask("confirm", false);
  window.prompt = ask("prompt", null);
  window.opened = [];
  window.open = (url, name, features) => {
    window.opened.push({ url, name, features });
    return null;
  };

  window.objectUrls = [];
  window.URL = class extends URL {
    static createObjectURL(blob) {
      const url = `blob:${window.location.origin}/${crypto.randomUUID()}`;
      window.objectUrls.push({ url, blob, revoked: false });
      return url;
    }
    static revokeObjectURL(url) {
      const entry = window.objectUrls.find((o) => o.url === url);
      if (entry) entry.revoked = true;
    }
  };

  const document = new Document(window, window.location.href);
  window.document = document;
  const shell = {};
  for (const name of ["html", "head", "body"])
    shell[name] = document.createElement(name);
  shell.html.append(shell.head, shell.body);
  document.appendChild(shell.html);
  parseInto(document, String(html), document, shell);
  return window;
}
