import { estimateTokens } from "./request.mjs";

// @-mentions in the message box and the context text they add to a prompt.

const contextBuiltins = [
  "code",
  "docs",
  "problems",
  "diff",
  "tree",
  "selection",
];

function contextOnly_(list) {
  return list.length === 1 ? list[0] : null;
}

// Whole path, else the only path that ends in these whole segments.
function contextFile_(name, files) {
  if (Object.hasOwn(files, name)) return name;
  if (!name) return null;
  return contextOnly_(
    Object.keys(files).filter((path) => path.endsWith("/" + name)),
  );
}

function contextResolve_(name, quoted, files, docs) {
  const doc = docs.find((d) => d.url === name);
  if (!quoted && /^https?:\/\//.test(name))
    return doc ? { kind: "doc", id: name } : null;
  if (!quoted && contextBuiltins.includes(name.toLowerCase()))
    return { kind: "builtin", id: name.toLowerCase() };
  if (Object.hasOwn(files, name)) return { kind: "file", id: name };
  if (doc) return { kind: "doc", id: name };
  const titled = contextOnly_(docs.filter((d) => name && d.title === name));
  if (titled) return { kind: "doc", id: titled.url };
  const path = contextFile_(name, files);
  return path === null ? null : { kind: "file", id: path };
}

const contextEnd_ = /[.,;:!?)\]]/;

// The few names that end in punctuation themselves, the longest first.
function contextOdd_(files, docs) {
  const names = docs.flatMap(({ url, title }) => [url, title]);
  for (const path of Object.keys(files)) {
    if (!contextEnd_.test(path.at(-1) ?? "")) continue;
    const parts = path.split("/");
    parts.forEach((_, i) => names.push(parts.slice(i).join("/")));
  }
  return names
    .filter((name) => name && contextEnd_.test(name.at(-1)))
    .sort((a, b) => b.length - a.length);
}

export function parseMentions(text, { files: allFiles, docs: allDocs }) {
  const files = allFiles || {};
  const docs = allDocs || [];
  let odd = null;
  const items = [];
  const unknown = new Set();
  const pattern =
    /(?<=^|[\s([])@(?:"((?:[^"\\\r\n]|\\[^\r\n])*)"|(?=\S)([^\s]+))/g;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const quoted = match[1] !== undefined;
    let name = quoted
      ? match[1].replace(/\\([\\"nr])/g, (_, c) =>
          c === "n" ? "\n" : c === "r" ? "\r" : c,
        )
      : match[2];
    let end = start + match[0].length;
    let found = contextResolve_(name, quoted, files, docs);
    if (!found && !quoted && contextEnd_.test(name.at(-1))) {
      const whole = name;
      let size = whole.length;
      while (size && contextEnd_.test(whole[size - 1])) size--;
      odd ??= contextOdd_(files, docs);
      const shorter = odd.filter(
        ({ length }) => length > size && length < whole.length,
      );
      for (name of [...shorter, whole.slice(0, size)]) {
        if (!whole.startsWith(name)) continue;
        found = name && contextResolve_(name, false, files, docs);
        if (found) break;
      }
      end -= whole.length - name.length;
    }
    if (found) items.push({ ...found, start, end });
    else if (name) unknown.add(name);
  }
  return { items, unknown: [...unknown] };
}

export function mentionToken(kind, id) {
  const plain =
    kind === "builtin" ||
    (kind === "doc" && /^https?:\/\/\S+$/.test(id)) ||
    (/^[\p{L}\p{N}_./-]*[\p{L}\p{N}_/-]$/u.test(id) &&
      !contextBuiltins.includes(id.toLowerCase()));
  if (plain) return "@" + id;
  const escaped = id
    .replace(/[\\"]/g, "\\$&")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");
  return `@"${escaped}"`;
}

function contextLines_(content) {
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function contextRender_({ header, lines }, keep = lines.length) {
  const runs = lines.join("\n").match(/`{3,}/g) || [];
  const fence = "`".repeat(
    runs.reduce((longest, run) => Math.max(longest, run.length), 2) + 1,
  );
  const note =
    keep < lines.length
      ? `\n[... last ${lines.length - keep} lines left out to save space ...]`
      : "";
  const body = lines
    .slice(0, keep)
    .map((line) => line + "\n")
    .join("");
  return `${header}\n${fence}\n${body}${fence}${note}`;
}

function contextProblems_(problems) {
  if (!Array.isArray(problems)) return problems;
  return problems
    .map((p) =>
      typeof p === "string" ? p : `${p.path}:${p.line ?? "?"} ${p.message}`,
    )
    .join("\n");
}

// The largest per-section size at which all sections fit together: what you
// get by always trimming whichever section is the biggest.
function contextLevel_(sizes, maxTokens) {
  const sorted = sizes.slice().sort((a, b) => a - b);
  let left = maxTokens;
  for (let i = 0; i < sorted.length; i++) {
    const share = Math.floor(left / (sorted.length - i));
    if (sorted[i] > share) return share;
    left -= sorted[i];
  }
  return Infinity;
}

export function buildContext(
  items,
  {
    files = {},
    docs = [],
    activePath,
    selection,
    problems,
    diff,
    maxTokens = Infinity,
  },
) {
  const sections = new Map();
  const skipped = new Set();
  const add = (label, title, content) => {
    if (typeof content !== "string" || !content) {
      skipped.add(label);
      return;
    }
    const lines = contextLines_(content);
    // A line break in a name must not end the header line.
    const header = title(lines.length).replace(/[\p{Cc}\u2028\u2029]+/gu, " ");
    if (!sections.has(label)) sections.set(label, { label, header, lines });
  };
  const addFile = (path) => {
    const exists = typeof path === "string" && Object.hasOwn(files, path);
    const count = (n) => `File: ${path} (${n} line${n === 1 ? "" : "s"})`;
    // An empty file is worth telling about: give it one empty line's fence.
    if (exists && files[path] === "")
      sections.set(path, { label: path, header: count(0), lines: [] });
    else add(path ?? "@code", count, exists ? files[path] : null);
  };
  const addDoc = (url, doc) =>
    add(url, () => `Reference page (untrusted text from ${url})`, doc?.content);
  for (const { kind, id } of items) {
    if (kind === "file") addFile(id);
    else if (kind === "doc")
      addDoc(
        id,
        docs.find((d) => d.url === id),
      );
    else if (id === "code") addFile(activePath);
    else if (id === "docs" && docs.length)
      docs.forEach((d) => addDoc(d.url, d));
    else {
      const texts = {
        problems: ["Problems", contextProblems_(problems)],
        diff: ["Changes (diff)", diff],
        tree: ["Project files", Object.keys(files).join("\n")],
        selection: ["Selected text", selection],
      };
      const [title, content] = Object.hasOwn(texts, id) ? texts[id] : [id];
      add("@" + id, () => title, content);
    }
  }

  const list = [...sections.values()].map((section) => {
    const text = contextRender_(section);
    return { ...section, text, size: estimateTokens(text + "\n\n") };
  });
  for (;;) {
    const level = contextLevel_(
      list.map((s) => s.size),
      maxTokens,
    );
    let misfit = null;
    const parts = list.map((section) => {
      if (section.size <= level) return section.text;
      let low = 0;
      let high = section.lines.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const text = contextRender_(section, middle);
        if (estimateTokens(text + "\n\n") <= level) low = middle;
        else high = middle - 1;
      }
      const text = low > 0 ? contextRender_(section, low) : "";
      if (!text) misfit = section;
      return text;
    });
    if (!misfit)
      return {
        text: parts.join("\n\n"),
        used: list.map((s) => s.label),
        skipped: [...skipped],
      };
    skipped.add(misfit.label);
    list.splice(list.indexOf(misfit), 1);
  }
}

export function composeUserContent(text, contextText, images) {
  const full = [contextText, text].filter(Boolean).join("\n\n");
  if (!images?.length) return full;
  const parts = images.map((image) => ({
    type: "image_url",
    image_url: { url: typeof image === "string" ? image : image.url },
  }));
  return full ? [{ type: "text", text: full }, ...parts] : parts;
}

export function rankSuggestions(query, { files, docs }) {
  const wanted = query.toLowerCase();
  const rank = (name, path) => {
    if (name.toLowerCase().startsWith(wanted)) return 0;
    const lower = path.toLowerCase();
    if (lower.startsWith(wanted) || lower.includes("/" + wanted)) return 1;
    const chars = [...wanted];
    let at = 0;
    for (const char of lower) if (char === chars[at]) at++;
    return at === chars.length ? 2 : 3;
  };
  const found = [];
  for (const path of Object.keys(files || {}))
    found.push({
      kind: "file",
      id: path,
      label: path,
      rank: rank(path.slice(path.lastIndexOf("/") + 1), path),
    });
  for (const { url, title } of docs || []) {
    const address = url.replace(/^https?:\/\//, "");
    found.push({
      kind: "doc",
      id: url,
      label: title || url,
      rank: rank(title || address, address),
    });
  }
  return found
    .filter((s) => s.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 8)
    .map(({ kind, id, label }) => ({ kind, id, label }));
}
