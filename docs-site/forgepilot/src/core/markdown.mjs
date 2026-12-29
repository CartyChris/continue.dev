// Markdown to safe HTML for hostile model output: every character of the input
// is escaped, only the tags written in this file are emitted.

const MD_MAX_DEPTH = 16;
const MD_MAX_COLUMNS = 100;
const MD_FENCE = /^[ \t]*(`{3,}|~{3,})([^]*)$/;
const MD_HEADING = /^ {0,3}(#{1,6})(?=[ \t]|$)/;
const MD_MARKER = /^[ \t]*([-*+]|\d{1,9}[.)])(?:([ \t]+)|$)/;
const MD_TASK = /^\[([ xX])\][ \t]+/;
const MD_QUOTE = /^ {0,3}> ?/;

function mdEscape(text) {
  const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
  return text.replace(/[&<>"']/g, (c) => map[c] ?? "&#39;");
}

// ---------------------------------------------------------------- inline

function mdSafeUrl(url) {
  const clean = url.replace(/[\u0000-\u0020\u007f-\u00a0\u2028\u2029]+/g, "");
  return /^(?:https?|mailto):/i.test(clean) ? clean : null;
}

const mdAnchor = (url, label) =>
  `<a href="${mdEscape(url)}" target="_blank" ` +
  `rel="noopener noreferrer nofollow">${label}</a>`;

// Parses `(url "title")` at `at`; the length and nesting limits keep it linear.
function mdLinkTarget(text, at) {
  const limit = Math.min(text.length, at + 4096);
  let depth = 0;
  let i = at + 1;
  for (; i < limit; i++) {
    const c = text[i];
    if (c === " " || c === "\n" || c === "\t") break;
    if (c === "(" && ++depth > 32) return null;
    if (c === ")" && depth-- === 0) break;
  }
  const url = text.slice(at + 1, i);
  const rest = text.slice(i, Math.min(limit, i + 512));
  const tail = /^(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/.exec(rest);
  return tail && { url, end: i + tail[0].length };
}

// End of a bare URL at `at`, without trailing punctuation.
function mdBareUrlEnd(text, at) {
  const stop = /[\s<>"`[\]]|$/g;
  stop.lastIndex = at;
  let end = stop.exec(text).index;
  let extra = 0; // closing parentheses without an opening one
  for (let i = at; i < end; i++) {
    if (text[i] === "(") extra--;
    else if (text[i] === ")") extra++;
  }
  for (; end > at; end--) {
    const c = text[end - 1];
    if (c === ")" && extra > 0) extra--;
    else if (!".,:;!?*_~'".includes(c)) break;
  }
  return end;
}

// CommonMark's delimiter algorithm. Runs over tokens, returns HTML.
function mdEmphasis(tokens) {
  const openers = [];
  const bottoms = new Map(); // below this index nothing matches such a closer
  for (const token of tokens) {
    if (!token.mark) continue;
    while (token.canClose && token.count > 0) {
      const key = `${token.mark}${token.size}${token.canOpen}`;
      const bottom = bottoms.get(key) ?? 0;
      let at = openers.length - 1;
      for (; at >= bottom; at--) {
        const o = openers[at];
        if (o.mark !== token.mark) continue;
        if (token.mark === "~") break;
        const both = o.canClose || token.canOpen;
        if (!both || (o.size + token.size) % 3 !== 0 || token.size % 3 === 0)
          break;
      }
      if (at < bottom) {
        bottoms.set(key, openers.length);
        break;
      }
      const opener = openers[at];
      const used = opener.count >= 2 && token.count >= 2 ? 2 : 1;
      const tag = token.mark === "~" ? "del" : used === 2 ? "strong" : "em";
      opener.count -= used;
      token.count -= used;
      opener.after = `<${tag}>${opener.after}`;
      token.before += `</${tag}>`;
      openers.length = opener.count > 0 ? at + 1 : at;
      for (const [k, v] of bottoms)
        if (v > openers.length) bottoms.set(k, openers.length);
    }
    if (token.canOpen && token.count > 0) openers.push(token);
  }
  return tokens
    .map((t) =>
      t.mark ? t.before + t.mark.repeat(t.count) + t.after : (t.html ?? ""),
    )
    .join("");
}

function mdDelimiter(text, at, end) {
  const prev = text[at - 1] ?? " ";
  const next = text[end] ?? " ";
  const space = /\s/;
  const punct = /[\p{P}\p{S}]/u;
  const left =
    !space.test(next) &&
    (!punct.test(next) || space.test(prev) || punct.test(prev));
  const right =
    !space.test(prev) &&
    (!punct.test(prev) || space.test(next) || punct.test(next));
  const word = text[at] === "_";
  return {
    mark: text[at],
    count: end - at,
    size: end - at,
    canOpen: left && (!word || !right || punct.test(prev)),
    canClose: right && (!word || !left || punct.test(next)),
    before: "",
    after: "",
  };
}

function mdInline(text) {
  const tokens = [];
  let brackets = []; // { token index, text index, image }
  let ticks = null; // run length -> start indexes, in reverse order
  let plain = 0;
  let i = 0;
  const flush = (end) => {
    if (end > plain) tokens.push({ html: mdEscape(text.slice(plain, end)) });
  };
  const emit = (end, token) => {
    flush(i);
    tokens.push(token);
    i = plain = end;
  };
  const special = /[\\`*_~[\]!\nhH]/g;
  while (i < text.length) {
    special.lastIndex = i;
    i = special.exec(text)?.index ?? text.length;
    if (i === text.length) break;
    const c = text[i];
    if (c === "\n") {
      emit(i + 1, { html: "<br>" });
    } else if (c === "\\") {
      if (/[!-/:-@[-`{-~]/.test(text[i + 1] ?? ""))
        emit(i + 2, { html: mdEscape(text[i + 1]) });
      else i++;
    } else if (c === "`") {
      if (!ticks) {
        ticks = new Map();
        for (const m of [...text.matchAll(/`+/g)].reverse()) {
          if (!ticks.has(m[0].length)) ticks.set(m[0].length, []);
          ticks.get(m[0].length).push(m.index);
        }
      }
      let end = i;
      while (text[end] === "`") end++;
      const size = end - i;
      const starts = ticks.get(size) ?? [];
      while (starts.length && starts.at(-1) < end) starts.pop();
      if (starts.length) {
        let code = text.slice(end, starts.at(-1)).replace(/\n/g, " ");
        if (/^ [^]* $/.test(code) && code.trim()) code = code.slice(1, -1);
        const html = `<code>${mdEscape(code)}</code>`;
        emit(starts.at(-1) + size, { html });
      } else i = end;
    } else if (c === "*" || c === "_" || c === "~") {
      let end = i;
      while (text[end] === c) end++;
      const size = end - i;
      if (c === "~" ? size === 2 : size <= 3) {
        emit(end, mdDelimiter(text, i, end));
      } else i = end;
    } else if (c === "[" || (c === "!" && text[i + 1] === "[")) {
      const image = c === "!";
      const end = image ? i + 2 : i + 1;
      flush(i);
      brackets.push({ token: tokens.length, start: end, image });
      tokens.push({ html: image ? "![" : "[" });
      i = plain = end;
    } else if (c === "]") {
      const open = brackets.pop();
      const target =
        open && text[i + 1] === "(" ? mdLinkTarget(text, i + 1) : null;
      if (!target) {
        i++;
        continue;
      }
      const url = mdSafeUrl(target.url);
      if (!url) {
        i = target.end;
        continue;
      }
      flush(i);
      const inner = tokens.splice(open.token).slice(1);
      let label;
      if (open.image) {
        label = mdEscape(text.slice(open.start, i).trim()) || "image";
        brackets = brackets.filter((b) => !b.image);
      } else {
        for (const t of inner) if (t.label) t.html = t.label;
        label = mdEmphasis(inner) || mdEscape(url);
        brackets = [];
      }
      tokens.push({ html: mdAnchor(url, label), label });
      i = plain = target.end;
    } else if (
      /^https?:\/\/[^\s]/i.test(text.slice(i, i + 9)) &&
      !/[\p{L}\p{N}]/u.test(text[i - 1] ?? "")
    ) {
      const end = mdBareUrlEnd(text, i);
      const url = text.slice(i, end);
      const label = mdEscape(url);
      if (/^https?:\/\/./i.test(url))
        emit(end, { html: mdAnchor(url, label), label });
      else i = Math.max(end, i + 1);
    } else i++;
  }
  flush(text.length);
  return mdEmphasis(tokens);
}

// ---------------------------------------------------------------- blocks

function mdLinesOf(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
}

function mdIndent(line) {
  let width = 0;
  for (const c of line) {
    if (c === " ") width++;
    else if (c === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

// Removes up to `width` columns of leading whitespace.
function mdDedent(line, width) {
  let i = 0;
  for (let seen = 0; seen < width; i++) {
    if (line[i] === " ") seen++;
    else if (line[i] === "\t") seen += 4 - (seen % 4);
    else break;
  }
  return line.slice(i);
}

function mdFenceOpen(line) {
  const m = MD_FENCE.exec(line);
  if (!m || (m[1][0] === "`" && m[2].includes("`"))) return null;
  return {
    mark: m[1][0],
    size: m[1].length,
    indent: mdIndent(line),
    info: m[2],
  };
}

function mdFenceCloses(line, fence) {
  const m = MD_FENCE.exec(line);
  return (
    m !== null &&
    m[1][0] === fence.mark &&
    m[1].length >= fence.size &&
    m[2].trim() === "" &&
    mdIndent(line) <= fence.indent + 3
  );
}

// `js`, `js src/a.js (1-20)`, `src/a.js` or `js title="src/a.js"`.
function mdFenceInfo(info) {
  const text = info.trim().slice(0, 500);
  const title = /\btitle=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(text);
  const head = /^\S*/.exec(text)[0];
  const looksLikePath = (s) => /[./]/.test(s) && !/^\{|=/.test(s);
  const strip = (s) => s.trim().replace(/ ?\(\d+-\d+\)$/, "");
  const extension = (file) => /\.(\w+)$/.exec(file)?.[1].toLowerCase() ?? "";
  if (looksLikePath(head)) {
    const file = strip(text);
    return { lang: extension(file), file };
  }
  if (title) {
    const file = title[1] ?? title[2] ?? title[3];
    const lang = head.startsWith("title=") ? extension(file) : head;
    return { lang, file };
  }
  const rest = strip(text.slice(head.length));
  return { lang: head, file: looksLikePath(rest) ? rest : "" };
}

function mdCodeBlock({ lang, file, code, closed }, options) {
  const button = (action, label) =>
    '<button type="button" class="code-btn" ' +
    `data-code-action="${action}">${label}</button>`;
  let buttons = button("copy", "Copy");
  if (options.actions && closed)
    buttons += button("apply", "Apply") + button("insert", "Insert");
  else if (options.actions && !options.live)
    buttons += '<small class="code-open">Not complete</small>';
  const body = options.highlight
    ? options.highlight(code, lang)
    : mdEscape(code);
  return (
    `<div class="code-block" data-lang="${mdEscape(lang)}" ` +
    `data-file="${mdEscape(file)}"><div class="code-head">` +
    `<span>${mdEscape(file || lang || "code")}</span>${buttons}</div>` +
    `<pre><code>${body}</code></pre></div>`
  );
}

const mdIsRule = (line) =>
  /^[ \t]*[-*_]/.test(line) &&
  /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.replace(/[ \t]/g, ""));

function mdCells(line) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  const cells = [""];
  for (const part of row.match(/\\\||\||\\|[^\\|]+/g) ?? []) {
    if (part === "|") cells.push("");
    else cells[cells.length - 1] += part === "\\|" ? "|" : part;
  }
  if (cells.length > 1 && cells.at(-1).trim() === "") cells.pop();
  return cells.map((cell) => cell.trim());
}

// Column alignments when a table starts at line `i`, otherwise null.
function mdTableAt(lines, i) {
  const next = lines[i + 1];
  if (!next?.includes("|") || !lines[i].includes("|")) return null;
  if (!/^[ \t|:-]+$/.test(next)) return null;
  const marks = mdCells(next);
  if (marks.length > MD_MAX_COLUMNS) return null;
  if (!marks.every((mark) => /^:?-+:?$/.test(mark))) return null;
  if (mdCells(lines[i]).length !== marks.length) return null;
  return marks.map((mark) => {
    if (mark.endsWith(":")) return mark.startsWith(":") ? "center" : "right";
    return mark.startsWith(":") ? "left" : "";
  });
}

// Fence opened by the content of a list line, behind any list markers.
function mdFenceInItem(line) {
  const marker = /[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/y;
  let at = 0;
  for (let n = 0; n < MD_MAX_DEPTH && marker.test(line); n++)
    at = marker.lastIndex;
  const rest = at ? " ".repeat(Math.min(at, 40)) + line.slice(at) : line;
  return mdFenceOpen(rest);
}

// Collects one list item starting at `i`: its dedented lines and the end.
function mdListItem(lines, i) {
  const m = MD_MARKER.exec(lines[i]);
  const indent = mdIndent(lines[i]);
  const gap = m[2] && m[2].length <= 4 ? m[2].length : 1;
  const content = indent + m[1].length + gap;
  const first = lines[i].slice(m[0].length);
  const item = [first];
  let fence = mdFenceInItem(first);
  let strip = 0; // set by the first indented line, models often under-indent
  let end = i + 1;
  for (; end < lines.length; end++) {
    const line = lines[end];
    if (line.trim() === "") {
      item.push("");
      continue;
    }
    const width = mdIndent(line);
    if (fence) {
      item.push(mdDedent(line, strip || content));
      if (mdFenceCloses(line, { ...fence, indent: content + fence.indent }))
        fence = null;
      continue;
    }
    if (width >= indent + 2) {
      strip ||= Math.min(width, content);
      const inner = mdDedent(line, strip);
      item.push(inner);
      fence = mdFenceInItem(inner);
      continue;
    }
    if (item.at(-1) === "" || mdStartsBlock(lines, end, true)) break;
    item.push(line.trim());
  }
  if (!fence) while (item.length > 1 && item.at(-1) === "") item.pop();
  return { item, end };
}

function mdStartsBlock(lines, i, inList) {
  const line = lines[i];
  const marker = MD_MARKER.exec(line);
  return (
    MD_HEADING.test(line) ||
    MD_QUOTE.test(line) ||
    mdIsRule(line) ||
    mdFenceOpen(line) !== null ||
    (marker !== null &&
      (inList || (marker[2] && /^(?:[-*+]|1[.)])$/.test(marker[1])))) ||
    mdTableAt(lines, i) !== null
  );
}

// Walks the blocks. With `ctx.found` it only collects code, so rendering and
// extraction always agree on what is code.
function mdBlocks(lines, ctx, depth = 0, tight = false) {
  const inline = ctx.found ? () => "" : mdInline;
  const nested = depth < MD_MAX_DEPTH;
  let out = "";
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = mdFenceOpen(line);
    if (fence) {
      const body = [];
      let closed = false;
      for (i++; i < lines.length && !closed; i++) {
        closed = mdFenceCloses(lines[i], fence);
        if (!closed) body.push(mdDedent(lines[i], fence.indent));
      }
      const code = body.join("\n") + (closed && body.length ? "\n" : "");
      const block = { ...mdFenceInfo(fence.info), code, closed };
      if (ctx.found) ctx.found.push(block);
      else out += mdCodeBlock(block, ctx.options);
      continue;
    }
    const heading = MD_HEADING.exec(line);
    if (heading) {
      let title = line.slice(heading[0].length).trim();
      let end = title.length;
      while (title[end - 1] === "#") end--;
      if (end === 0 || /[ \t]/.test(title[end - 1]))
        title = title.slice(0, end);
      const tag = `h${Math.min(6, heading[1].length + 2)}`;
      out += `<${tag}>${inline(title.trim())}</${tag}>`;
      i++;
      continue;
    }
    if (mdIsRule(line)) {
      out += "<hr>";
      i++;
      continue;
    }
    if (nested && MD_QUOTE.test(line)) {
      const quote = [];
      for (; i < lines.length && MD_QUOTE.test(lines[i]); i++)
        quote.push(lines[i].replace(MD_QUOTE, ""));
      out += `<blockquote>${mdBlocks(quote, ctx, depth + 1)}</blockquote>`;
      continue;
    }
    const marker = MD_MARKER.exec(line);
    if (nested && marker) {
      const ordered = marker[1].length > 1;
      const start = ordered ? Number.parseInt(marker[1], 10) : 1;
      out += ordered
        ? start === 1
          ? "<ol>"
          : `<ol start="${start}">`
        : "<ul>";
      while (i < lines.length) {
        const m = MD_MARKER.exec(lines[i]);
        if (!m || m[1].length > 1 !== ordered || mdIsRule(lines[i])) break;
        const { item, end } = mdListItem(lines, i);
        i = end;
        const task = MD_TASK.exec(item[0]);
        if (task) item[0] = item[0].slice(task[0].length);
        const checked = task && task[1] !== " " ? " checked" : "";
        out += task
          ? `<li class="task"><input type="checkbox" disabled${checked}> `
          : "<li>";
        out += mdBlocks(item, ctx, depth + 1, !item.includes("")) + "</li>";
      }
      out += ordered ? "</ol>" : "</ul>";
      continue;
    }
    const aligns = mdTableAt(lines, i);
    if (aligns) {
      const row = (text, tag) =>
        `<tr>${mdCells(text)
          .slice(0, aligns.length)
          .map((cell, n) => {
            const align = aligns[n] && ` align="${aligns[n]}"`;
            return `<${tag}${align}>${inline(cell)}</${tag}>`;
          })
          .join("")}</tr>`;
      out += `<table><thead>${row(line, "th")}</thead><tbody>`;
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) {
        if (mdFenceOpen(lines[i])) break;
        out += row(lines[i], "td");
      }
      out += "</tbody></table>";
      continue;
    }
    const paragraph = [line.trim()];
    for (i++; i < lines.length && lines[i].trim() !== ""; i++) {
      if (mdStartsBlock(lines, i, false)) break;
      paragraph.push(lines[i].trim());
    }
    const html = inline(paragraph.join("\n"));
    out += tight ? html : `<p>${html}</p>`;
  }
  return out;
}

// options.actions adds Apply and Insert buttons to closed code blocks, and a
// remark to one that is not, unless options.live: the text is still arriving;
// options.highlight(code, lang) must return safe HTML.
export function renderMarkdown(text, options = {}) {
  return mdBlocks(mdLinesOf(text), { options, found: null });
}

export function extractCodeBlocks(text) {
  const found = [];
  mdBlocks(mdLinesOf(text), { options: {}, found });
  return found;
}

// The file in an edit reply: the longest closed block, else the unclosed one,
// else null, so prose never replaces a file.
export function singleFileFrom(text) {
  const blocks = extractCodeBlocks(text);
  const closed = blocks.filter((block) => block.closed);
  if (closed.length === 0) return blocks[0]?.code ?? null;
  return closed.reduce((a, b) => (b.code.length > a.code.length ? b : a)).code;
}
