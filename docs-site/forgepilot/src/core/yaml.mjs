// The part of YAML that Continue's config.yaml uses. Error messages give a line
// number and never quote the text, because the text may hold an API key.
const YAML_MAX_DEPTH = 100;
const yamlEscapes = {
  0: "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  "\t": "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\x85",
  _: "\xa0",
  L: "\u2028",
  P: "\u2029",
};
const yamlWords = new Map([
  ["", null],
  ["~", null],
  ...["null", "Null", "NULL"].map((w) => [w, null]),
  ...["true", "True", "TRUE"].map((w) => [w, true]),
  ...["false", "False", "FALSE"].map((w) => [w, false]),
  ...[".inf", ".Inf", ".INF", "+.inf"].map((w) => [w, Infinity]),
  ["-.inf", -Infinity],
  [".nan", NaN],
]);

const yamlPlainValue = (text) => {
  if (yamlWords.has(text)) return yamlWords.get(text);
  if (
    /^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i.test(text) ||
    /^0(x[\da-f]+|o[0-7]+)$/i.test(text)
  )
    return Number(text);
  return text;
};

// A loop, because /[ \t]+$/ takes quadratic time on hostile input.
const yamlTrimEnd = (s) => {
  let end = s.length;
  while (s[end - 1] === " " || s[end - 1] === "\t") end--;
  return s.slice(0, end);
};
const yamlNoComment = (s) => {
  const start = s.search(/[ \t]#/);
  return yamlTrimEnd(start < 0 ? s : s.slice(0, start));
};

export function parseYaml(text) {
  const lines = text.replace(/^\ufeff/, "").split(/\r\n?|\n/);
  if (lines.at(-1) === "") lines.pop();
  let at = 0; // the line being read

  const fail = (message, line = at) => {
    throw new Error(`YAML line ${line + 1}: ${message}`);
  };
  const deeper = (depth) =>
    depth >= YAML_MAX_DEPTH ? fail("nested too deep.") : depth + 1;
  const indentOf = (line) => /^ */.exec(line)[0].length;
  const isMarker = (line) => /^(---|\.\.\.)([ \t]|$)/.test(line);
  const isBlank = (line) => /^[ \t]*(#.*)?$/.test(line);

  // Moves to the next line with content; null at the end of the document.
  const peek = () => {
    while (at < lines.length && isBlank(lines[at])) at++;
    if (at >= lines.length || isMarker(lines[at])) return null;
    const indent = indentOf(lines[at]);
    const body = lines[at].slice(indent);
    if (body[0] === "\t") fail("use spaces, not tabs, to indent.");
    return { indent, body };
  };

  const setKey = (map, key, value, line) => {
    if (key === "__proto__") fail('"__proto__" cannot be a name.', line);
    if (Object.hasOwn(map, key)) fail("this name is used twice.", line);
    map[key] = value;
  };

  const checkPlain = (value) => {
    const c = value[0];
    if (c === "&") fail("anchors (&) are not supported. Use quotes for text.");
    if (c === "*") fail("aliases (*) are not supported. Use quotes for text.");
    if (c === "!") fail("tags (!) are not supported. Use quotes for text.");
    if (
      /^([,\]}|>%@`"']|[-?:]([ \t]|$))/.test(value) ||
      /:([ \t]|$)/.test(value)
    )
      fail("put quotes around text with special characters.");
  };

  // Quoted and [flow] values can run over several lines. `src` is the present
  // line; its end reads as "\n".
  let src = "";
  let pos = 0;
  let opened = 0;
  const char = () => {
    if (pos < src.length) return src[pos];
    if (at + 1 >= lines.length) fail("this is never closed.", opened);
    return "\n";
  };
  const advance = () => {
    if (pos < src.length) {
      pos++;
    } else {
      src = lines[++at];
      pos = 0;
    }
  };
  const skipSpace = () => {
    while (src[pos] === " " || src[pos] === "\t") pos++;
  };

  const readQuoted = () => {
    const quote = src[pos++];
    let before = ""; // finished lines
    let out = "";
    let kept = 0; // trailing spaces before this point were escaped on purpose
    for (;;) {
      const c = char();
      advance();
      if (c === "\n") {
        before += out.slice(0, kept) + yamlTrimEnd(out.slice(kept));
        let breaks = 0;
        for (skipSpace(); char() === "\n"; skipSpace()) {
          advance();
          breaks++;
        }
        before += breaks ? "\n".repeat(breaks) : " ";
        out = "";
        kept = 0;
      } else if (c === quote) {
        if (quote === '"' || src[pos] !== "'") return before + out;
        out += "'";
        pos++;
      } else if (c === "\\" && quote === '"') {
        const e = char();
        advance();
        if (e === "\n") {
          skipSpace();
        } else if (Object.hasOwn(yamlEscapes, e)) {
          out += yamlEscapes[e];
        } else {
          const size = { x: 2, u: 4, U: 8 }[e];
          const hex = src.slice(pos, pos + size);
          if (!size || hex.length < size || /[^\da-f]/i.test(hex))
            fail("unknown \\ escape. Use single quotes for plain text.");
          const code = parseInt(hex, 16);
          if (code > 0x10ffff) fail("unknown \\ escape.");
          out += String.fromCodePoint(code);
          pos += size;
        }
        kept = out.length;
      } else {
        out += c;
      }
    }
  };

  const skipFlowSpace = () => {
    for (;;) {
      const c = char();
      if (/[ \t\n]/.test(c)) advance();
      else if (c === "#" && /[ \t]/.test(src[pos - 1] ?? " ")) pos = src.length;
      else return c;
    }
  };

  const readFlowPlain = () => {
    const start = pos;
    while (
      pos < src.length &&
      !/[,[\]{}]/.test(src[pos]) &&
      !(
        src[pos] === ":" && /^([ \t,[\]{}]|$)/.test(src.slice(pos + 1, pos + 2))
      ) &&
      !(src[pos] === "#" && /[ \t]/.test(src[pos - 1]))
    )
      pos++;
    const value = yamlTrimEnd(src.slice(start, pos));
    if (!value) fail("a value is missing between the brackets.");
    checkPlain(value);
    return value;
  };

  const readFlow = (depth) => {
    const c = skipFlowSpace();
    if (c === '"' || c === "'") return readQuoted();
    if (c !== "[" && c !== "{") return yamlPlainValue(readFlowPlain());
    deeper(depth);
    pos++;
    const close = c === "[" ? "]" : "}";
    const out = c === "[" ? [] : {};
    while (skipFlowSpace() !== close) {
      if (c === "[") {
        out.push(readFlow(depth + 1));
      } else {
        const line = at;
        const quoted = /["']/.test(src[pos]);
        const key = quoted ? readQuoted() : readFlowPlain();
        if (key === "<<" && !quoted) fail("merge keys (<<) are not supported.");
        let value = null;
        if (skipFlowSpace() === ":") {
          pos++;
          if (!/[,}]/.test(skipFlowSpace())) value = readFlow(depth + 1);
        }
        setKey(out, key, value, line);
      }
      const after = skipFlowSpace();
      if (after === ",") pos++;
      else if (after !== close) fail("expected a comma or a closing bracket.");
    }
    pos++;
    return out;
  };

  const readBlockText = (header, parent) => {
    const match =
      /^([|>])(?:([1-9])([-+])?|([-+])([1-9])?)?[ \t]*(?:[ \t]#.*)?$/.exec(
        header,
      );
    if (!match) fail("put quotes around text with special characters.");
    const chomp = match[3] ?? match[4];
    const given = match[2] ?? match[5];
    let indent = given && Math.max(parent, 0) + Number(given);
    const body = [];
    for (at++; at < lines.length; at++) {
      const line = lines[at];
      if (!/^ *$/.test(line)) {
        indent ??= indentOf(line);
        if (indentOf(line) < indent || indent <= parent) break;
        if (parent < 0 && isMarker(line)) break;
      }
      body.push(line);
    }
    let kept = body.map((line) => line.slice(indent ?? line.length));
    let blanks = 0;
    while (kept.length && kept.at(-1) === "") {
      kept.pop();
      blanks++;
    }
    let out = "";
    if (match[1] === "|") {
      out = kept.join("\n");
    } else {
      let breaks = 0;
      let last = null;
      const isMore = (line) => /^[ \t]/.test(line);
      for (const line of kept) {
        if (line === "") {
          breaks++;
          continue;
        }
        if (last === null) out = "\n".repeat(breaks);
        else if (isMore(line) || isMore(last)) out += "\n".repeat(breaks + 1);
        else out += breaks ? "\n".repeat(breaks) : " ";
        out += line;
        last = line;
        breaks = 0;
      }
    }
    if (chomp === "-") return out;
    if (chomp === "+") return out + "\n".repeat(blanks + (kept.length ? 1 : 0));
    return kept.length ? out + "\n" : "";
  };

  // A value that starts at `rest`, the end of line `at`; moves past it.
  const readInline = (rest, parent, depth) => {
    if (/^[|>]/.test(rest)) return readBlockText(rest, parent);
    if (/^["'[{]/.test(rest)) {
      src = rest;
      pos = 0;
      opened = at;
      const value = readFlow(depth);
      if (!/^([ \t]+#.*|[ \t]*)$/.test(src.slice(pos)))
        fail("unexpected text after the closing quote or bracket.");
      at++;
      return value;
    }
    let out = yamlNoComment(rest);
    checkPlain(out);
    let ended = /[ \t]#/.test(rest);
    let breaks = 0;
    for (at++; at < lines.length && !ended; at++) {
      const line = lines[at];
      if (/^[ \t]*$/.test(line)) {
        breaks++;
        continue;
      }
      if (indentOf(line) <= parent || isBlank(line) || isMarker(line)) break;
      const part = line.replace(/^[ \t]+/, "");
      if (/:([ \t]|$)/.test(yamlNoComment(part)))
        fail("wrong indentation, or text with a colon that needs quotes.");
      out += (breaks ? "\n".repeat(breaks) : " ") + yamlNoComment(part);
      breaks = 0;
      ended = /[ \t]#/.test(part);
    }
    return yamlPlainValue(out);
  };

  // Splits "key: rest"; null when the text is not a map entry.
  const splitKey = (body) => {
    const quoted =
      /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')(?=[ \t]*:([ \t]|$))/.exec(body);
    if (quoted) {
      src = quoted[0];
      pos = 0;
      opened = at;
      const key = readQuoted();
      const rest = body.slice(quoted[0].length).replace(/^[ \t]*:[ \t]*/, "");
      return { key, rest };
    }
    if (/^["'[{#]/.test(body)) return null;
    if (/^\?([ \t]|$)/.test(body)) fail("complex keys (?) are not supported.");
    const colon = /:([ \t]|$)/.exec(body);
    const comment = /[ \t]#/.exec(body);
    if (!colon || (comment && comment.index < colon.index)) return null;
    const key = yamlTrimEnd(body.slice(0, colon.index));
    if (!key) fail("a name is missing before the colon.");
    checkPlain(key);
    if (key === "<<") fail("merge keys (<<) are not supported.");
    return { key, rest: body.slice(colon.index + 1).replace(/^[ \t]+/, "") };
  };

  const isItem = (body) => /^-([ \t]|$)/.test(body);

  // The value of an entry whose own line has nothing after "key:" or "-".
  const readBelow = (parent, sameIndentList, depth) => {
    at++;
    const next = peek();
    if (!next) return null;
    const isList =
      sameIndentList && next.indent === parent && isItem(next.body);
    return next.indent > parent || isList ? readNode(parent, depth) : null;
  };

  const readList = (indent, depth) => {
    const out = [];
    for (let next; (next = peek());) {
      if (next.indent > indent) fail("wrong indentation.");
      if (next.indent < indent || !isItem(next.body)) break;
      const rest = next.body.replace(/^-[ \t]*/, "");
      if (!rest || rest[0] === "#") {
        out.push(readBelow(indent, false, depth));
      } else if (isItem(rest) || splitKey(rest)) {
        // "- a: 1" reads as a map that starts at the column of "a".
        const column = indent + next.body.length - rest.length;
        lines[at] = " ".repeat(column) + rest;
        out.push(readNode(indent, depth));
      } else {
        out.push(readInline(rest, indent, depth));
      }
    }
    return out;
  };

  const readMap = (indent, depth) => {
    const out = {};
    for (let next; (next = peek());) {
      if (next.indent > indent) fail("wrong indentation.");
      if (next.indent < indent) break;
      const line = at;
      const entry = isItem(next.body) ? null : splitKey(next.body);
      if (!entry) fail('expected "name: value" here.');
      const { key, rest } = entry;
      const value =
        !rest || rest[0] === "#"
          ? readBelow(indent, true, depth)
          : readInline(rest, indent, depth);
      setKey(out, key, value, line);
    }
    return out;
  };

  const readNode = (parent, depth) => {
    const next = peek();
    if (!next) return null;
    if (isItem(next.body)) return readList(next.indent, deeper(depth));
    if (splitKey(next.body)) return readMap(next.indent, deeper(depth));
    return readInline(next.body, parent, depth);
  };

  if (peek() === null && /^---/.test(lines[at] ?? ""))
    lines[at] = lines[at].replace(/^---/, "   ");
  const value = readNode(-1, 0);
  if (peek()) fail("unexpected text; check the indentation.");
  if (/^\.\.\./.test(lines[at] ?? "")) {
    at++;
    while (at < lines.length && isBlank(lines[at])) at++;
  }
  if (at < lines.length) fail("only one document per file is supported.");
  return value;
}

const yamlText = (s) => {
  const isPlain =
    /^[\p{L}_$/(]/u.test(s) &&
    !/[\p{Cc}\p{Cs}\u2028\u2029\ufeff]|: | #|:$/u.test(s) &&
    s.trim() === s &&
    yamlPlainValue(s) === s &&
    !/^(y|n|yes|no|on|off)$/i.test(s); // booleans to older YAML readers
  if (isPlain) return s;
  return JSON.stringify(s).replace(
    /[\x7f-\x9f\u2028\u2029\ufeff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
};

const yamlIndent = (lines) => lines.map((line) => (line ? `  ${line}` : line));

// `head` goes on the parent's line (null for a map or list), `body` below it.
const yamlNode = (value, depth) => {
  if (depth > YAML_MAX_DEPTH) throw new Error("This is nested too deep.");
  if (typeof value === "string") {
    const isBlock =
      value.includes("\n") &&
      /^\n*[^\s]/.test(value) &&
      !/[^\P{Cc}\n\t]|[\p{Cs}\u2028\u2029\ufeff]|^[ \t]+$/mu.test(value);
    if (!isBlock) return { head: yamlText(value), body: [] };
    const chomp = !value.endsWith("\n")
      ? "-"
      : value.endsWith("\n\n")
        ? "+"
        : "";
    const lines = value.replace(/\n$/, "").split("\n");
    return { head: `|${chomp}`, body: yamlIndent(lines) };
  }
  if (typeof value === "number") {
    if (Number.isNaN(value)) return { head: ".nan", body: [] };
    if (!Number.isFinite(value))
      return { head: value > 0 ? ".inf" : "-.inf", body: [] };
    return { head: Object.is(value, -0) ? "-0" : String(value), body: [] };
  }
  if (typeof value !== "object" || value === null)
    return { head: String(value ?? null), body: [] };
  const body = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const node = yamlNode(item, depth + 1);
      if (node.head !== null) body.push(`- ${node.head}`, ...node.body);
      else body.push(`- ${node.body[0]}`, ...yamlIndent(node.body.slice(1)));
    }
    return body.length ? { head: null, body } : { head: "[]", body };
  }
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (key === "__proto__") throw new Error('"__proto__" cannot be a name.');
    const node = yamlNode(item, depth + 1);
    if (node.head !== null)
      body.push(`${yamlText(key)}: ${node.head}`, ...node.body);
    else body.push(`${yamlText(key)}:`, ...yamlIndent(node.body));
  }
  return body.length ? { head: null, body } : { head: "{}", body };
};

export function toYaml(value) {
  const { head, body } = yamlNode(value, 0);
  return [...(head === null ? [] : [head]), ...body].join("\n") + "\n";
}
