// The project's files: a plain object of clean relative path -> text.
// Paths and contents may come from a model or an import, so nothing here
// trusts them.

const WORKSPACE_MAX_PATH = 260;
const WORKSPACE_MAX_LINE = 2000;
// C0/C1 controls, line separators, and the bidi marks that disguise a name.
const WORKSPACE_CONTROL =
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/;

/** A clean relative path, or null when the path must not be used. */
export function normalizePath(p) {
  if (typeof p !== "string") return null;
  const raw = p.trim().replace(/\\/g, "/");
  if (!raw || raw.endsWith("/") || WORKSPACE_CONTROL.test(raw)) return null;
  const parts = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (segment === "prototype" || segment in Object.prototype) {
      return null;
    } else {
      parts.push(segment);
    }
  }
  const path = parts.join("/");
  if (!path || path.length > WORKSPACE_MAX_PATH) return null;
  return /(^|\/)\.{1,2}$/.test(raw) ? null : path;
}

function workspaceCopy(files) {
  return Object.assign(Object.create(null), files);
}

function workspacePath(p) {
  const path = normalizePath(p);
  if (path === null) throw new Error("Invalid file path.");
  return path;
}

export function hasFile(files, p) {
  const path = normalizePath(p);
  return path !== null && Object.hasOwn(files, path);
}

/** The file's text, or null when there is no such file. */
export function readFile(files, p) {
  return hasFile(files, p) ? files[normalizePath(p)] : null;
}

/** Throws on an invalid path. */
export function withFile(files, p, content) {
  const next = workspaceCopy(files);
  next[workspacePath(p)] = String(content);
  return next;
}

export function withoutFile(files, p) {
  const next = workspaceCopy(files);
  const path = normalizePath(p);
  if (path !== null) delete next[path];
  return next;
}

/** Throws when `from` is missing or `to` is invalid or already taken. */
export function renameFile(files, from, to) {
  const source = workspacePath(from);
  const target = workspacePath(to);
  if (!hasFile(files, source)) throw new Error(`No such file: ${source}`);
  if (source === target) return workspaceCopy(files);
  if (hasFile(files, target)) throw new Error(`File exists: ${target}`);
  return withFile(withoutFile(files, source), target, files[source]);
}

/**
 * Why `p` cannot be the name of a new file beside `files`: a sentence, or null
 * when it can. Many computers cannot tell a.js from A.js, so neither may we.
 */
export function pathClash(files, p) {
  const path = normalizePath(p);
  if (path === null)
    return "That name cannot be used. Try one like src/app.js, without .. or special characters.";
  for (const other of Object.keys(files)) {
    const isInside = other.length > path.length;
    const [short, long] = isInside ? [path, other] : [other, path];
    const isSame = short.length === long.length;
    if (!isSame && long[short.length] !== "/") continue;
    const start = long.slice(0, short.length);
    if (start.toLowerCase() !== short.toLowerCase()) continue;
    if (isInside) return `${path} is a folder.`;
    if (!isSame) return `${other} is a file, so it cannot hold other files.`;
    return other === path
      ? `${path} already exists.`
      : `${other} already exists, and a name may not differ only in capital letters.`;
  }
  return null;
}

const workspaceCollator = new Intl.Collator("en", { numeric: true });

/** The root directory node (name and path ""); invalid paths are left out. */
export function buildTree(paths) {
  const root = { name: "", path: "", type: "dir", children: [] };
  const dirs = new Map([["", root]]);
  const dirFor = (path) => {
    if (dirs.has(path)) return dirs.get(path);
    const cut = path.lastIndexOf("/");
    const node = {
      name: path.slice(cut + 1),
      path,
      type: "dir",
      children: [],
    };
    dirs.set(path, node);
    dirFor(cut < 0 ? "" : path.slice(0, cut)).children.push(node);
    return node;
  };
  for (const path of new Set(paths.map(normalizePath))) {
    if (path === null) continue;
    const cut = path.lastIndexOf("/");
    dirFor(cut < 0 ? "" : path.slice(0, cut)).children.push({
      name: path.slice(cut + 1),
      path,
      type: "file",
      children: [],
    });
  }
  for (const { children } of dirs.values()) {
    children.sort(
      (a, b) =>
        (a.type === "file") - (b.type === "file") ||
        workspaceCollator.compare(a.name, b.name) ||
        (a.name < b.name ? -1 : 1),
    );
  }
  return root;
}

/**
 * Compiles a path filter to a test for paths. `*` and `?` stay inside one
 * folder, `**` crosses folders, `{a,b}` is a choice; the whole path must
 * match. All ways to match are followed side by side, so none can take long.
 */
export function globMatcher(glob) {
  const parts = glob.match(/\*{2,}\/|\*{2,}|[^]/gu) ?? [];
  // Where to go on from a "{", "," or "}" without using up a character.
  const choices = new Map();
  const open = [];
  let balanced = true;
  parts.forEach((part, i) => {
    if (part === "{") open.push([i]);
    else if (part === "," && open.length) open.at(-1).push(i);
    else if (part === "}") {
      const marks = open.pop();
      if (!marks) balanced = false;
      else {
        for (const mark of [...marks, i]) choices.set(mark, [i + 1]);
        choices.set(
          marks[0],
          marks.map((mark) => mark + 1),
        );
      }
    }
  });
  if (open.length || !balanced) choices.clear();
  // A place from here on is inside the folders of the "**/" that far before.
  const inside = parts.length + 1;
  const free = (i) => {
    if (choices.has(i)) return choices.get(i);
    if (!parts[i]?.startsWith("*")) return [];
    return parts[i].endsWith("/") ? [i + 1, i + inside] : [i + 1];
  };
  const spread = (todo) => {
    const places = new Set();
    while (todo.length) {
      const i = todo.pop();
      if (places.has(i)) continue;
      places.add(i);
      todo.push(...free(i));
    }
    return places;
  };
  return (path) => {
    let places = spread([0]);
    for (const char of path) {
      const next = [];
      for (const i of places) {
        const part = parts[i];
        if (i >= inside) {
          next.push(i);
          if (char === "/") next.push(i - inside + 1);
        } else if (choices.has(i) || part === undefined) continue;
        else if (part === "**" || (part.length > 2 && !part.endsWith("/")))
          next.push(i);
        else if (part === "*" || part === "?") {
          if (char !== "/") next.push(part === "*" ? i : i + 1);
        } else if (part === char) next.push(i + 1);
      }
      if (!next.length) return false;
      places = spread(next);
    }
    return places.has(parts.length);
  };
}

function workspaceQuery(query, { regex, caseSensitive }) {
  if (typeof query !== "string" || !query) return { error: "Empty search." };
  const source = regex ? query : query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  try {
    return { pattern: new RegExp(source, caseSensitive ? "g" : "gi") };
  } catch (error) {
    return { error: `Invalid regular expression: ${error.message}` };
  }
}

function workspaceSelect(files, include) {
  const matches = include ? globMatcher(include) : null;
  return Object.keys(files)
    .filter((path) => !matches || matches(path))
    .sort(workspaceCollator.compare);
}

/** Line and column start at 1; every match on a line is a hit. */
export function searchFiles(files, query, opts = {}) {
  const { regex, include, limit = 100, budgetMs = 500, now = Date.now } = opts;
  const hits = [];
  const { pattern, error } = workspaceQuery(query, opts);
  if (error) return { hits, truncated: false, error };
  const deadline = now() + budgetMs;
  for (const path of workspaceSelect(files, include)) {
    const lines = files[path].split(/\r\n|\n|\r/);
    for (let i = 0; i < lines.length; i++) {
      if (regex && now() > deadline) return { hits, truncated: true };
      const line = regex ? lines[i].slice(0, WORKSPACE_MAX_LINE) : lines[i];
      for (const match of line.matchAll(pattern)) {
        if (hits.length >= limit) return { hits, truncated: true };
        const end = match.index + match[0].length;
        const from = end > WORKSPACE_MAX_LINE ? match.index : 0;
        hits.push({
          path,
          line: i + 1,
          column: match.index + 1,
          text: line.slice(from, from + WORKSPACE_MAX_LINE),
        });
      }
    }
  }
  return { hits, truncated: false };
}

/**
 * Replaces what searchFiles would find (same options, no limit). `$1` works
 * only with `regex`. On an error, or out of time, nothing is replaced.
 */
export function replaceAll(files, query, replacement, opts = {}) {
  const { regex, include, budgetMs = 500, now = Date.now } = opts;
  const { pattern, error } = workspaceQuery(query, opts);
  if (error) return { files, changed: [], error };
  const deadline = now() + budgetMs;
  const next = workspaceCopy(files);
  const changed = [];
  for (const path of workspaceSelect(files, include)) {
    // Odd entries are the line ends, kept as they are.
    const parts = files[path].split(/(\r\n|\n|\r)/);
    let count = 0;
    for (let i = 0; i < parts.length; i += 2) {
      if (regex && now() > deadline) {
        return { files, changed: [], error: "The search took too long." };
      }
      const cut = regex ? WORKSPACE_MAX_LINE : parts[i].length;
      const line = parts[i].slice(0, cut);
      const found = [...line.matchAll(pattern)].length;
      if (!found) continue;
      count += found;
      parts[i] =
        line.replace(pattern, regex ? replacement : () => replacement) +
        parts[i].slice(cut);
    }
    if (!count) continue;
    next[path] = parts.join("");
    changed.push({ path, count });
  }
  return { files: next, changed };
}

/**
 * The text of a worker that runs the two functions above with patterns, some
 * of which would never end: a worker can be stopped. It takes the message
 * [name, ...arguments] and answers with what the function returns.
 */
export function searchWorkerSource() {
  return [
    `const WORKSPACE_MAX_LINE = ${WORKSPACE_MAX_LINE};`,
    'const workspaceCollator = new Intl.Collator("en", { numeric: true });',
    workspaceCopy,
    globMatcher,
    workspaceQuery,
    workspaceSelect,
    searchFiles,
    replaceAll,
    `globalThis.onmessage = ({ data: [name, ...args] }) =>
  postMessage((name === "replaceAll" ? replaceAll : searchFiles)(...args));`,
  ].join("\n");
}
