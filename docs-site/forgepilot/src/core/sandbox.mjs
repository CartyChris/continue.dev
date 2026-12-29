// Isolation for code the workbench did not write itself: HTML previews and the
// "run JavaScript" tool. Everything here is built on one rule: such code only
// ever runs in an <iframe sandbox> WITHOUT allow-same-origin. It then has an
// opaque origin, so it cannot read this page's DOM (where the API key field
// is), its localStorage, or its workspace. It can only post messages, and those
// are checked in readSandboxMessage() and shown as plain text.
import { normalizePath } from "./workspace.mjs";

// No allow-same-origin, allow-popups, allow-top-navigation or allow-modals. No
// allow-downloads either: a download link is a request the policy can't stop.
export const PREVIEW_SANDBOX = "allow-scripts allow-forms allow-pointer-lock";
export const RUNNER_SANDBOX = "allow-scripts";

const sandboxTextTypes = {
  css: "text/css",
  html: "text/html",
  js: "text/javascript",
  json: "application/json",
  mjs: "text/javascript",
  svg: "image/svg+xml",
  txt: "text/plain",
};

const sandboxJson = (value) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

const sandboxInlineScript = (code) =>
  code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!-{2}/g, "<\\!--");
const sandboxInlineStyle = (code) => code.replace(/<\/(style)/gi, "<\\/$1");

/** `network`: false, true for every https address, or a list of host names. */
export function previewPolicy(network) {
  const hosts = Array.isArray(network)
    ? network.filter((host) => /^[a-z0-9.-]+(:\d+)?$/i.test(host))
    : [];
  const web = network === true ? ["https:"] : hosts.map((h) => `https://${h}`);
  const socket = network === true ? ["wss:"] : hosts.map((h) => `wss://${h}`);
  const net = web.map((source) => ` ${source}`).join("");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' data: blob:${net}`,
    `style-src 'unsafe-inline' data: blob:${net}`,
    `img-src data: blob:${net}`,
    `font-src data: blob:${net}`,
    `media-src data: blob:${net}`,
    `connect-src data: blob:${[...web, ...socket].map((source) => ` ${source}`).join("")}`,
    "worker-src blob: data:",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    // Not every browser knows this one, so the boot script helps.
    ...(network === true ? [] : ["webrtc 'block'"]),
  ].join("; ");
}

export function runnerPolicy() {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' blob:",
    "worker-src blob:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "webrtc 'block'",
  ].join("; ");
}

/** Resolve a link found in `fromPath` to a workspace path, or null. */
export function resolveLocal(files, fromPath, ref) {
  const clean = String(ref || "")
    .trim()
    .replace(/[?#].*$/, "");
  if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("//"))
    return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // keep the text as written
  }
  const parts = decoded.startsWith("/") ? [] : fromPath.split("/").slice(0, -1);
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  const path = normalizePath(parts.join("/"));
  if (!path) return null;
  for (const candidate of [
    path,
    `${path}.js`,
    `${path}.mjs`,
    `${path}/index.js`,
  ]) {
    if (Object.hasOwn(files, candidate)) return candidate;
  }
  return null;
}

const sandboxImportPattern =
  /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"'\n]+)\2/g;

/** Relative module specifiers in a source, as [{ specifier, path }]. */
export function localImports(files, path, source) {
  const found = [];
  for (const match of source.matchAll(sandboxImportPattern)) {
    const specifier = match[3];
    if (!/^(\.{1,2}\/|\/)/.test(specifier)) continue;
    found.push({ specifier, path: resolveLocal(files, path, specifier) });
  }
  return found;
}

const sandboxRewriteImports = (files, path, source, urlFor) =>
  source.replace(sandboxImportPattern, (whole, lead, quote, specifier) => {
    if (!/^(\.{1,2}\/|\/)/.test(specifier)) return whole;
    const target = resolveLocal(files, path, specifier);
    return target ? `${lead}${quote}${urlFor(target)}${quote}` : whole;
  });

const sandboxDataUrl = (path, text) => {
  const ext = path.split(".").pop().toLowerCase();
  const type = sandboxTextTypes[ext] || "text/plain";
  const encoded = encodeURIComponent(text).replace(/'/g, "%27");
  return `data:${type};charset=utf-8,${encoded}`;
};

/** Replace each whole script element, in one pass over the text. */
const sandboxEachScript = (html, replace) => {
  const opening = /<script\b[^>]{0,2000}>/gi;
  const closing = /<\/script\s{0,100}>/gi;
  const out = [];
  let from = 0;
  for (let open; (open = opening.exec(html));) {
    const start = open.index + open[0].length;
    closing.lastIndex = start;
    const close = closing.exec(html);
    if (!close) break;
    const end = close.index + close[0].length;
    out.push(
      html.slice(from, open.index),
      replace(
        html.slice(open.index, end),
        open[0],
        html.slice(start, close.index),
      ),
    );
    from = end;
    opening.lastIndex = end;
  }
  out.push(html.slice(from));
  return out.join("");
};

// Runs first inside the preview. Talks to the workbench only by postMessage.
// The storage stand-ins exist because an opaque origin throws on localStorage,
// which would break many ordinary pages.
function sandboxPreviewBoot(token, online) {
  const parentWindow = window.parent;
  let left = 500;
  const show = (value, depth) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.stack || String(value);
    if (typeof value === "function") return `[function ${value.name}]`;
    if (value && value.nodeType === 1) return value.outerHTML.slice(0, 300);
    if (value && typeof value === "object") {
      if (depth > 3) return "[...]";
      try {
        const seen = new Set();
        return JSON.stringify(value, (_, inner) => {
          if (inner && typeof inner === "object") {
            if (seen.has(inner)) return "[circular]";
            seen.add(inner);
          }
          return typeof inner === "bigint" ? `${inner}n` : inner;
        });
      } catch {
        return String(value);
      }
    }
    return String(value);
  };
  const send = (type, level, values) => {
    if (left <= 0) return;
    left -= 1;
    const text = values
      .map((value) => {
        try {
          return show(value, 0);
        } catch {
          return "[unreadable]";
        }
      })
      .join(" ")
      .slice(0, 4000);
    parentWindow.postMessage({ forgepilot: token, type, level, text }, "*");
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level].bind(console);
    console[level] = (...values) => {
      send("console", level, values);
      original(...values);
    };
  }
  window.addEventListener(
    "error",
    (event) => {
      if (event.target && event.target !== window) {
        const from = event.target.src || event.target.href || "";
        send("console", "error", [`Could not load ${from}`]);
        return;
      }
      const where = event.lineno ? ` (line ${event.lineno})` : "";
      send("console", "error", [
        `${event.message}${where}`,
        event.error && event.error.stack ? `\n${event.error.stack}` : "",
      ]);
    },
    true,
  );
  window.addEventListener("unhandledrejection", (event) =>
    send("console", "error", ["Unhandled rejection:", event.reason]),
  );
  document.addEventListener("securitypolicyviolation", (event) => {
    const uri = String(event.blockedURI || "");
    if (/^(https?|wss?):/.test(uri)) send("blocked", "warn", [uri]);
  });
  window.alert = (message) => send("console", "info", ["alert:", message]);
  window.confirm = (message) => {
    send("console", "info", ["confirm (answered yes):", message]);
    return true;
  };
  window.prompt = (message, fallback) => {
    send("console", "info", ["prompt (answered with its default):", message]);
    return fallback === undefined ? null : String(fallback);
  };
  const memoryStorage = () => {
    const map = new Map();
    return {
      get length() {
        return map.size;
      },
      key: (index) => [...map.keys()][index] ?? null,
      getItem: (key) => (map.has(String(key)) ? map.get(String(key)) : null),
      setItem: (key, value) => void map.set(String(key), String(value)),
      removeItem: (key) => void map.delete(String(key)),
      clear: () => map.clear(),
    };
  };
  for (const name of ["localStorage", "sessionStorage"]) {
    try {
      Object.defineProperty(window, name, {
        value: memoryStorage(),
        configurable: true,
      });
    } catch {
      // the browser keeps its own
    }
  }
  if (!online) {
    // Two ways out that the content policy does not cover everywhere. A frame
    // inside this one would get its own untouched RTCPeerConnection, and
    // connection hints open a connection to an address of the page's choice.
    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
      try {
        Object.defineProperty(window, name, { value: undefined });
      } catch {
        // not there
      }
    }
    const banned =
      "iframe, frame, object, embed, link[rel~='preconnect' i], link[rel~='dns-prefetch' i], link[rel~='prefetch' i], link[rel~='preload' i], link[rel~='modulepreload' i]";
    // Kept from before the page's own code runs, which could replace them.
    const { matches, querySelectorAll, remove } = Element.prototype;
    const inFragment = DocumentFragment.prototype.querySelectorAll;
    const Observer = MutationObserver;
    const observe = Observer.prototype.observe;
    const call = Function.prototype.call.bind(Function.prototype.call);
    const sweep = (node) => {
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      if (node.nodeType === 1 && call(matches, node, banned)) {
        send("console", "warn", [
          `Removed <${node.localName}>: it only works with internet allowed.`,
        ]);
        call(remove, node);
        return;
      }
      const find = node.nodeType === 1 ? querySelectorAll : inFragment;
      for (const inner of call(find, node, banned)) sweep(inner);
    };
    const watch = (root) => {
      const observer = new Observer((records) => {
        for (const record of records) {
          if (record.type === "attributes") sweep(record.target);
          else for (const node of record.addedNodes) sweep(node);
        }
      });
      call(observe, observer, root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["rel"],
      });
    };
    watch(document);
    // A closed shadow root made by the parser can't be watched, so there are
    // none: buildPreview() renames the attribute, and so does this at run time.
    const flat = (html) =>
      String(html).replace(/shadowrootmode/gi, "data-shadowroot-off");
    const wrap = (target, name) => {
      const original = target?.[name];
      if (typeof original !== "function") return;
      target[name] = function wrapped(...values) {
        return original.call(this, ...values.map(flat));
      };
    };
    wrap(Document.prototype, "write");
    wrap(Document.prototype, "writeln");
    wrap(Document, "parseHTMLUnsafe");
    wrap(Element.prototype, "setHTMLUnsafe");
    wrap(ShadowRoot.prototype, "setHTMLUnsafe");
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function attachShadow(options) {
      const root = attach.call(this, options);
      watch(root);
      return root;
    };
  }
  window.addEventListener("load", () => send("ready", "info", ["loaded"]));
}

const sandboxAttribute = (tag, name) => {
  const match = tag.match(
    new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
  );
  return match ? (match[1] ?? match[2] ?? match[3]) : null;
};

/**
 * Build the srcdoc of a preview: the entry page with its local styles, scripts,
 * modules and images put inline.
 */
export function buildPreview(files, entry, { token, allowNetwork = false }) {
  const missing = [];
  const moduleMap = {};
  const pending = [];
  const wantModule = (path) => {
    if (Object.hasOwn(moduleMap, path)) return;
    moduleMap[path] = true;
    pending.push(path);
  };
  const moduleUrl = (path) => {
    wantModule(path);
    return `forgepilot:/${encodeURI(path)}`;
  };
  const asset = (from, ref) => {
    const path = resolveLocal(files, from, ref);
    return path ? sandboxDataUrl(path, files[path]) : null;
  };
  // Each style file goes in once per page. Otherwise a file that imports itself
  // twice would double with every level.
  const styled = new Set();
  const styleText = (path) =>
    files[path]
      .replace(
        /@import\s+(?:url\(\s*)?["']?([^"')\s;]{1,500})["']?\s*\)?([^;{}\n]{0,200});/gi,
        (whole, ref, media) => {
          const target = resolveLocal(files, path, ref);
          if (!target) return whole;
          if (styled.has(target)) return "";
          styled.add(target);
          const inner = styleText(target);
          return media.trim() ? `@media ${media.trim()} {${inner}}` : inner;
        },
      )
      .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (whole, _, ref) => {
        const url = asset(path, ref);
        return url ? `url("${url}")` : whole;
      });
  const note = (ref) => {
    if (!/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref) && !missing.includes(ref))
      missing.push(ref);
  };

  let body = String(files[entry] ?? "").replace(/^\s*<!doctype[^>]*>/i, "");
  if (allowNetwork !== true)
    body = body.replace(/shadowrootmode/gi, "data-shadowroot-off");
  body = body.replace(/<link\b[^>]{0,2000}>/gi, (tag) => {
    const rel = sandboxAttribute(tag, "rel") || "";
    // Hints open a connection before anything here could stop them.
    if (allowNetwork !== true && /preconnect|prefetch|preload/i.test(rel))
      return "";
    if (!/\bstylesheet\b/i.test(rel)) return tag;
    const href = sandboxAttribute(tag, "href") || "";
    const path = resolveLocal(files, entry, href);
    if (!path) {
      note(href);
      return tag;
    }
    styled.add(path);
    const media = sandboxAttribute(tag, "media");
    const attr = media ? ` media="${media.replace(/"/g, "&quot;")}"` : "";
    return `<style${attr}>${sandboxInlineStyle(styleText(path))}</style>`;
  });
  let ownImports = {};
  body = sandboxEachScript(body, (whole, open, inline) => {
    if (/^importmap$/i.test(sandboxAttribute(open, "type") || "")) {
      // A page may hold one import map only, so the page's joins ours.
      try {
        ownImports = { ...JSON.parse(inline).imports };
        return "";
      } catch {
        return whole;
      }
    }
    const src = sandboxAttribute(open, "src");
    const isModule =
      (sandboxAttribute(open, "type") || "").toLowerCase() === "module";
    if (src === null) {
      if (!isModule) return whole;
      const code = sandboxRewriteImports(files, entry, inline, moduleUrl);
      return `${open}${sandboxInlineScript(code)}</${"script"}>`;
    }
    const path = resolveLocal(files, entry, src);
    if (!path) {
      note(src);
      return whole;
    }
    if (isModule) {
      const url = moduleUrl(path);
      return `<script type="module">import ${JSON.stringify(url)};</${"script"}>`;
    }
    const url = sandboxDataUrl(path, files[path]);
    if (/\s(defer|async)\b/i.test(open))
      return `<script defer src="${url}"></${"script"}>`;
    return `<script>${sandboxInlineScript(files[path])}</${"script"}>`;
  });
  body = body.replace(
    /(<(?:img|source|image|use|audio|video)\b[^>]{0,2000}?\s(?:src|href|xlink:href|poster)\s*=\s*)(["'])([^"']+)\2/gi,
    (whole, lead, quote, ref) => {
      const url = asset(entry, ref);
      if (!url) {
        if (!ref.startsWith("#") && !ref.includes("${")) note(ref);
        return whole;
      }
      return `${lead}${quote}${url}${quote}`;
    },
  );

  const imports = ownImports;
  while (pending.length) {
    const path = pending.pop();
    const code = sandboxRewriteImports(files, path, files[path], moduleUrl);
    for (const item of localImports(files, path, files[path])) {
      if (!item.path) note(item.specifier);
    }
    imports[`forgepilot:/${encodeURI(path)}`] = sandboxDataUrl(
      path.endsWith(".mjs") || path.endsWith(".js") ? path : `${path}.js`,
      code,
    );
  }
  const map = Object.keys(imports).length
    ? `<script type="importmap">${sandboxJson({ imports })}</${"script"}>`
    : "";

  // The policy and the boot script are ALWAYS the first bytes. Looking for the
  // page's own <head> instead would let a page that mentions <head> in a comment
  // swallow them. The parser puts them in an implied <head>, and the page's own
  // <html>/<head> tags then merge into it.
  const html =
    `<!doctype html><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${previewPolicy(allowNetwork)}">` +
    `<meta http-equiv="x-dns-prefetch-control" content="off">` +
    `<script>(${sandboxInlineScript(sandboxPreviewBoot.toString())})(${sandboxJson(token)}, ${allowNetwork === true})</${"script"}>` +
    map +
    body;
  return { html, missing };
}

/**
 * Accept a message only from the frame we made, carrying the token we gave it.
 * Everything in it stays untrusted text.
 */
export function readSandboxMessage(event, frameWindow, token) {
  // A structured clone can hold {toString: 1}, on which String() throws.
  const text = (value, limit) =>
    (typeof value === "string"
      ? value
      : typeof value === "object" && value !== null
        ? "[object]"
        : String(value ?? "")
    ).slice(0, limit);
  const data = event && event.data;
  if (!frameWindow || event.source !== frameWindow) return null;
  if (!data || typeof data !== "object" || data.forgepilot !== token)
    return null;
  const levels = ["log", "info", "warn", "error", "debug"];
  if (data.type === "result") {
    const list = (value, limit) =>
      Array.isArray(value) ? value.slice(0, limit) : [];
    return {
      type: "result",
      ok: data.ok === true,
      timedOut: data.timedOut === true,
      error: data.error == null ? null : text(data.error, 4000),
      value: data.value == null ? null : text(data.value, 4000),
      logs: list(data.logs, 200).map((entry) => ({
        level: levels.includes(entry?.level) ? entry.level : "log",
        text: text(entry?.text, 2000),
      })),
      tests: list(data.tests, 500).map((entry) => ({
        name: text(entry?.name, 200),
        ok: entry?.ok === true,
        error: entry?.error == null ? null : text(entry.error, 1000),
      })),
      ms: Number.isFinite(data.ms) ? data.ms : 0,
    };
  }
  if (!["console", "blocked", "ready"].includes(data.type)) return null;
  return {
    type: data.type,
    level: levels.includes(data.level) ? data.level : "log",
    text: text(data.text, 4000),
  };
}

// Runs inside the worker: console capture plus a small test kit, so the agent
// can check its own work.
export function sandboxWorkerBoot(scope, entryUrl) {
  const post = scope.postMessage.bind(scope);
  const logs = [];
  const tests = [];
  const show = (value) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.stack || String(value);
    if (typeof value === "function") return `[function ${value.name}]`;
    if (value instanceof Map) return `Map ${show([...value])}`;
    if (value instanceof Set) return `Set ${show([...value])}`;
    if (value && typeof value === "object") {
      try {
        return JSON.stringify(value, (_, inner) =>
          typeof inner === "bigint" ? `${inner}n` : inner,
        );
      } catch {
        return String(value);
      }
    }
    return String(value);
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    scope.console[level] = (...values) => {
      if (logs.length < 200)
        logs.push({ level, text: values.map(show).join(" ").slice(0, 2000) });
    };
  }
  for (const name of [
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "importScripts",
    "indexedDB",
    "caches",
    "Worker",
  ]) {
    try {
      Object.defineProperty(scope, name, { value: undefined });
    } catch {
      // the content policy blocks the network in any case
    }
  }
  const same = (a, b) => {
    if (Object.is(a, b)) return true;
    if (typeof a !== "object" || typeof b !== "object" || !a || !b)
      return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (a instanceof Date) return a.getTime() === b.getTime();
    if (a instanceof RegExp) return String(a) === String(b);
    if (a instanceof Map || a instanceof Set)
      return a.size === b.size && same([...a], [...b]);
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
    );
  };
  const fail = (message, fallback) => {
    if (message instanceof Error) throw message;
    throw new Error(message || fallback);
  };
  const assert = (value, message) => {
    if (!value) fail(message, `Expected a true value, got ${show(value)}`);
  };
  const equal = (a, b, message) => {
    if (!Object.is(a, b)) fail(message, `Expected ${show(b)}, got ${show(a)}`);
  };
  const deepEqual = (a, b, message) => {
    if (!same(a, b)) fail(message, `Expected ${show(b)}, got ${show(a)}`);
  };
  const matches = (error, expected) =>
    expected === undefined ||
    (expected instanceof RegExp
      ? expected.test(String(error?.message ?? error))
      : typeof expected === "string"
        ? String(error?.message ?? error).includes(expected)
        : typeof expected === "function"
          ? error instanceof expected
          : true);
  const throws = (fn, expected, message) => {
    try {
      fn();
    } catch (error) {
      if (!matches(error, expected))
        fail(message, `Threw something else: ${show(error)}`);
      return;
    }
    fail(message, "Expected it to throw");
  };
  const rejects = async (work, expected, message) => {
    try {
      await (typeof work === "function" ? work() : work);
    } catch (error) {
      if (!matches(error, expected))
        fail(message, `Rejected with something else: ${show(error)}`);
      return;
    }
    fail(message, "Expected it to reject");
  };
  Object.assign(assert, {
    ok: assert,
    equal,
    strictEqual: equal,
    notEqual: (a, b, message) => {
      if (Object.is(a, b)) fail(message, `Did not expect ${show(a)}`);
    },
    deepEqual,
    deepStrictEqual: deepEqual,
    notDeepEqual: (a, b, message) => {
      if (same(a, b)) fail(message, `Did not expect ${show(a)}`);
    },
    match: (text, pattern, message) => {
      if (!pattern.test(text))
        fail(message, `${show(text)} does not match ${pattern}`);
    },
    throws,
    rejects,
    fail: (message) => fail(message, "Failed"),
  });
  assert.notStrictEqual = assert.notEqual;
  assert.notDeepStrictEqual = assert.notDeepEqual;
  assert.strict = assert;
  const expect = (value) => {
    const make = (negated) => {
      const check = (pass, text) => {
        if (pass === negated)
          throw new Error(
            `Expected ${show(value)} ${negated ? "not " : ""}${text}`,
          );
      };
      const count = value?.length ?? value?.size;
      return {
        toBe: (other) => check(Object.is(value, other), `to be ${show(other)}`),
        toEqual: (other) =>
          check(same(value, other), `to equal ${show(other)}`),
        toStrictEqual: (other) =>
          check(same(value, other), `to equal ${show(other)}`),
        toBeTruthy: () => check(!!value, "to be truthy"),
        toBeFalsy: () => check(!value, "to be falsy"),
        toBeNull: () => check(value === null, "to be null"),
        toBeUndefined: () => check(value === undefined, "to be undefined"),
        toBeDefined: () => check(value !== undefined, "to be defined"),
        toBeInstanceOf: (type) =>
          check(value instanceof type, `to be a ${type.name}`),
        toBeGreaterThan: (n) => check(value > n, `to be above ${n}`),
        toBeGreaterThanOrEqual: (n) => check(value >= n, `to be at least ${n}`),
        toBeLessThan: (n) => check(value < n, `to be below ${n}`),
        toBeLessThanOrEqual: (n) => check(value <= n, `to be at most ${n}`),
        toBeCloseTo: (n, digits = 2) =>
          check(Math.abs(value - n) < 10 ** -digits / 2, `to be close to ${n}`),
        toHaveLength: (n) => check(count === n, `to have length ${n}`),
        toMatch: (pattern) =>
          check(
            pattern instanceof RegExp
              ? pattern.test(value)
              : String(value).includes(pattern),
            `to match ${pattern}`,
          ),
        toContain: (item) =>
          check(
            typeof value === "string"
              ? value.includes(item)
              : [...value].includes(item),
            `to contain ${show(item)}`,
          ),
        toHaveProperty: (key) =>
          check(value != null && key in Object(value), `to have "${key}"`),
        toThrow: (expected) => {
          let threw = false;
          try {
            value();
          } catch (error) {
            threw = matches(error, expected);
          }
          check(threw, "to throw");
        },
      };
    };
    return { ...make(false), not: make(true) };
  };
  const queue = [];
  const before = [];
  const after = [];
  const groups = [];
  const test = (name, options, fn) => {
    const run = typeof options === "function" ? options : fn;
    queue.push({
      name: [...groups, String(name)].join(" > "),
      run,
      before: [...before],
      after: [...after],
    });
  };
  test.skip = () => {};
  const describe = (name, fn) => {
    groups.push(String(name));
    const marks = [before.length, after.length];
    try {
      fn();
    } finally {
      groups.pop();
      before.length = marks[0];
      after.length = marks[1];
    }
  };
  Object.assign(scope, {
    test,
    it: test,
    describe,
    suite: describe,
    expect,
    assert,
    beforeEach: (fn) => void before.push(fn),
    afterEach: (fn) => void after.push(fn),
  });
  const started = Date.now();
  const finish = (extra) =>
    post({
      ok: !extra.error && tests.every((entry) => entry.ok),
      logs,
      tests,
      ms: Date.now() - started,
      ...extra,
    });
  scope.addEventListener("unhandledrejection", (event) => {
    logs.push({
      level: "error",
      text: `Unhandled rejection: ${show(event.reason)}`.slice(0, 2000),
    });
  });
  return import(entryUrl)
    .then(async (module) => {
      for (const entry of queue) {
        try {
          for (const hook of entry.before) await hook();
          await entry.run?.({ name: entry.name });
          tests.push({ name: entry.name, ok: true, error: null });
        } catch (error) {
          tests.push({ name: entry.name, ok: false, error: show(error) });
        } finally {
          for (const hook of entry.after) {
            try {
              await hook();
            } catch (error) {
              logs.push({ level: "error", text: show(error) });
            }
          }
        }
      }
      const value = module.default;
      finish({
        error: null,
        value: value === undefined ? null : show(await value).slice(0, 4000),
      });
    })
    .catch((error) => finish({ error: show(error), value: null }));
}

// Runs inside the runner frame. A worker does the work, so an endless loop can
// be stopped from here without freezing the workbench.
function sandboxRunnerBoot(token, plan, workerSource, timeoutMs) {
  const urls = {};
  const link = (code) =>
    code.replace(/\u0001(\d+)\u0002/g, (_, index) => urls[index]);
  plan.forEach((code, index) => {
    urls[index] = URL.createObjectURL(
      new Blob([link(code)], { type: "text/javascript" }),
    );
  });
  const entry = urls[plan.length - 1];
  const worker = new Worker(
    URL.createObjectURL(
      new Blob([`(${workerSource})(self, ${JSON.stringify(entry)});`], {
        type: "text/javascript",
      }),
    ),
  );
  let finished = false;
  const done = (result) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    worker.terminate();
    window.parent.postMessage(
      { ...result, forgepilot: token, type: "result" },
      "*",
    );
  };
  const timer = setTimeout(
    () =>
      done({
        ok: false,
        timedOut: true,
        error: `Stopped after ${timeoutMs / 1000} seconds. It may be an endless loop.`,
        ms: timeoutMs,
      }),
    timeoutMs,
  );
  worker.onmessage = (event) => done(event.data);
  worker.onerror = (event) =>
    done({ ok: false, error: event.message || "The code could not start." });
}

const sandboxNodeShims = {
  "node:test":
    "const { test, it, describe, suite, beforeEach, afterEach } = globalThis;\nexport { test, it, describe, suite, beforeEach, afterEach };\nexport default test;\n",
  "node:assert":
    "const a = globalThis.assert;\nexport const { ok, equal, strictEqual, notEqual, notStrictEqual, deepEqual, deepStrictEqual, notDeepEqual, notDeepStrictEqual, match, throws, rejects, fail, strict } = a;\nexport default a;\n",
};

/**
 * Order an entry file and its local imports so that each module's own imports
 * come before it. Modules are linked in the frame through blob: addresses, so
 * the text holds \u0001index\u0002 marks where an address goes.
 */
export function planRun(files, { path, code }) {
  const entryPath = path || "__run__.js";
  const all = code == null ? files : { ...files, [entryPath]: String(code) };
  if (!Object.hasOwn(all, entryPath))
    return { error: `There is no file named ${entryPath}.` };
  const plan = [];
  const index = new Map();
  const open = [];
  let error = null;
  const shim = (name) => {
    const key = name.replace(/^(node:)?(assert)(\/strict)?$/, "node:assert");
    if (!Object.hasOwn(sandboxNodeShims, key)) return null;
    if (!index.has(key)) {
      plan.push(sandboxNodeShims[key]);
      index.set(key, plan.length - 1);
    }
    return index.get(key);
  };
  const visit = (file) => {
    if (error || index.has(file)) return;
    if (/\.(ts|tsx|jsx)$/i.test(file)) {
      error = `${file} needs a compiler. Only plain JavaScript can run here.`;
      return;
    }
    if (open.includes(file)) {
      error = `These files import each other in a circle: ${[...open.slice(open.indexOf(file)), file].join(" -> ")}.`;
      return;
    }
    open.push(file);
    const text = all[file].replace(/[\u0001\u0002]/g, "");
    const linked = text.replace(
      sandboxImportPattern,
      (whole, lead, quote, specifier) => {
        if (error) return whole;
        if (/^(\.{1,2}\/|\/)/.test(specifier)) {
          const target = resolveLocal(all, file, specifier);
          if (!target) {
            // A sentence in a string can look like an import, so this is only
            // an error when the browser meets it for real.
            return whole;
          }
          visit(target);
          return index.has(target)
            ? `${lead}${quote}\u0001${index.get(target)}\u0002${quote}`
            : whole;
        }
        const position = shim(specifier);
        return position === null
          ? whole
          : `${lead}${quote}\u0001${position}\u0002${quote}`;
      },
    );
    open.pop();
    if (error) return;
    if (file.endsWith(".json")) plan.push(`export default ${linked};\n`);
    else plan.push(linked);
    index.set(file, plan.length - 1);
  };
  visit(entryPath);
  return error ? { error } : { plan };
}

/** The srcdoc of a runner frame for a plan made by planRun(). */
export function buildRunner(plan, { token, timeoutMs = 5000 }) {
  const call = [token, plan, sandboxWorkerBoot.toString(), timeoutMs]
    .map(sandboxJson)
    .join(", ");
  return (
    `<!doctype html><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${runnerPolicy()}">` +
    `<script>(${sandboxInlineScript(sandboxRunnerBoot.toString())})(${call})</${"script"}>`
  );
}

/** A run result as text for the model or the console panel. */
export function describeRun(result) {
  const lines = [];
  const failed = result.tests.filter((entry) => !entry.ok);
  if (result.tests.length)
    lines.push(
      `Tests: ${result.tests.length - failed.length} passed, ${failed.length} failed.`,
    );
  for (const entry of failed)
    lines.push(`FAILED ${entry.name}: ${entry.error}`);
  if (result.error) lines.push(`Error: ${result.error}`);
  if (result.value != null) lines.push(`Default export: ${result.value}`);
  if (result.logs.length) {
    lines.push("Console:");
    for (const entry of result.logs)
      lines.push(`[${entry.level}] ${entry.text}`);
  }
  if (!lines.length) lines.push("Ran without errors and printed nothing.");
  return lines.join("\n");
}
