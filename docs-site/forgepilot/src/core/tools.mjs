import { diffHunks } from "./diff.mjs";
import { globMatcher, hasFile, normalizePath } from "./workspace.mjs";
import { pathClash, renameFile, searchFiles } from "./workspace.mjs";
import { withFile, withoutFile } from "./workspace.mjs";

// The agent's tools. Arguments come from a model, so every one is checked
// here. A result for the model that starts with "Error: " is a failed call.

const TOOL_MAX_RESULT = 16000;
const TOOL_NOTE_ROOM = 200;

function toolDef(name, description, properties = {}, required = []) {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, required },
    },
  };
}

const toolText = (description) => ({ type: "string", description });
const toolLine = (description) => ({
  type: "integer",
  minimum: 1,
  description,
});
const toolPath = toolText("Path relative to the project, like src/app.js");
const toolGlob = {
  ...toolText("Path filter such as **/*.js or src/**"),
  maxLength: 200,
};

export const TOOL_DEFS = [
  toolDef(
    "read_file",
    "Read a file. Lines are numbered like `12| code`; the number is not part of the file.",
    {
      path: toolPath,
      start_line: toolLine("First line to read, from 1"),
      end_line: toolLine("Last line to read"),
    },
    ["path"],
  ),
  toolDef("list_files", "List the project's files.", { glob: toolGlob }),
  toolDef(
    "search_files",
    "Search file contents, ignoring case. Works line by line.",
    {
      query: toolText("Text to find"),
      regex: { type: "boolean", description: "Treat query as a JS regex" },
      glob: toolGlob,
    },
    ["query"],
  ),
  toolDef(
    "edit_file",
    "Change parts of a file. Edits apply in order; if one fails, none is kept. Read the file first.",
    {
      path: toolPath,
      edits: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: {
            old_text: {
              ...toolText(
                "Text in the file now, without line numbers. Must match exactly one place unless replace_all.",
              ),
              minLength: 1,
            },
            new_text: toolText("Text to put there"),
            replace_all: {
              type: "boolean",
              description: "Replace every match",
            },
          },
          required: ["old_text", "new_text"],
        },
      },
    },
    ["path", "edits"],
  ),
  toolDef(
    "write_file",
    "Create a file, or replace all of its content. Prefer edit_file for changes.",
    { path: toolPath, content: toolText("The complete new content") },
    ["path", "content"],
  ),
  toolDef(
    "rename_file",
    "Rename or move a file.",
    { from: toolPath, to: toolPath },
    ["from", "to"],
  ),
  toolDef("delete_file", "Delete a file.", { path: toolPath }, ["path"]),
  toolDef("view_diff", "Show every change made since this run began."),
  toolDef("check_file", "Check a file for errors.", { path: toolPath }, [
    "path",
  ]),
  toolDef(
    "run_js",
    "Run JavaScript in an isolated sandbox and return its output. Give either path or code.",
    { path: toolPath, code: toolText("JavaScript to run") },
  ),
  toolDef(
    "ask_user",
    "Ask the person one question and wait for the answer.",
    { question: toolText("The question") },
    ["question"],
  ),
  toolDef(
    "finish",
    "End the run when the work is done.",
    { summary: toolText("What was done, for the person") },
    ["summary"],
  ),
];

const toolRisks = new Map([
  ["read_file", "read"],
  ["list_files", "read"],
  ["search_files", "read"],
  ["view_diff", "read"],
  ["edit_file", "write"],
  ["write_file", "write"],
  ["rename_file", "write"],
  ["delete_file", "write"],
  ["check_file", "run"],
  ["run_js", "run"],
  ["ask_user", "talk"],
  ["finish", "talk"],
]);

/** Unknown names count as "run", the class that always deserves a question. */
export function toolRisk(name) {
  return toolRisks.get(name) ?? "run";
}

export function toolsFor(mode) {
  if (mode === "agent") return TOOL_DEFS;
  if (mode !== "plan") return [];
  return TOOL_DEFS.filter(({ function: { name } }) =>
    ["read", "talk"].includes(toolRisk(name)),
  );
}

/** Checks a value against the small part of JSON Schema used above. */
function toolCheck(schema, value, label) {
  const bad = (what) => {
    throw new Error(`"${label}" ${what}.`);
  };
  const type = schema.type;
  if (type === "array") {
    if (!Array.isArray(value)) bad("must be an array");
    if (!value.length) bad("must not be empty");
    return value.map((item, i) =>
      toolCheck(schema.items, item, `${label}[${i}]`),
    );
  }
  if (type === "integer") {
    if (!Number.isInteger(value)) bad("must be an integer");
    if (value < schema.minimum) bad(`must be at least ${schema.minimum}`);
    return value;
  }
  if (type !== "object") {
    if (typeof value !== type) bad(`must be a ${type}`);
    if (type === "string" && value.length < (schema.minLength ?? 0))
      bad("must not be empty");
    if (type === "string" && value.length > (schema.maxLength ?? Infinity))
      bad(`must be at most ${schema.maxLength} characters`);
    return value;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    bad("must be an object");
  const prefix = label === "arguments" ? "" : `${label}.`;
  const out = {};
  for (const [key, part] of Object.entries(schema.properties)) {
    const given = Object.hasOwn(value, key) ? value[key] : undefined;
    if (given != null) {
      out[key] = toolCheck(part, given, prefix + key);
    } else if (schema.required.includes(key)) {
      const extra = Object.keys(value)
        .filter((name) => !Object.hasOwn(schema.properties, name))
        .slice(0, 5)
        .map((name) => JSON.stringify(name.slice(0, 40)));
      throw new Error(
        `Missing required field "${prefix}${key}".` +
          (extra.length ? ` Unknown fields given: ${extra.join(", ")}.` : ""),
      );
    }
  }
  return out;
}

/** `raw` is the model's JSON text (or an object). Fields we don't know go. */
export function parseToolArgs(name, raw) {
  const def = TOOL_DEFS.find((tool) => tool.function.name === name);
  if (!def) {
    const known = TOOL_DEFS.map((tool) => tool.function.name).join(", ");
    return {
      error: `Unknown tool "${String(name).slice(0, 60)}". Use one of: ${known}.`,
    };
  }
  let value = raw ?? {};
  if (typeof value === "string") {
    try {
      value = value.trim() ? JSON.parse(value) : {};
    } catch (error) {
      return {
        error: `The arguments of ${name} are not valid JSON (${error.message}). Send the call again with one complete JSON object; split very long content into smaller calls.`,
      };
    }
  }
  try {
    const args = toolCheck(def.function.parameters, value, "arguments");
    if (name === "run_js" && (args.path == null) === (args.code == null))
      throw new Error(`Give either "path" or "code".`);
    return { args };
  } catch (error) {
    return { error: `Wrong arguments for ${name}: ${error.message}` };
  }
}

const toolLines = (text) => text.split(/\r\n|\n|\r/);
const toolLineAt = (text, index) => toolLines(text.slice(0, index)).length;

/**
 * `text` with \n line ends (and, with `trim`, no trailing blanks), plus a way
 * back from a span in it to the span in the original.
 */
function toolLoosen(text, trim) {
  const rows = [];
  let out = "";
  for (let pos = 0; pos <= text.length;) {
    const newline = text.indexOf("\n", pos);
    const next = newline < 0 ? text.length : newline;
    const stop = newline > pos && text[next - 1] === "\r" ? next - 1 : next;
    let end = stop;
    while (trim && end > pos && /[ \t]/.test(text[end - 1])) end--;
    rows.push({ at: out.length, pos, size: end - pos, stop, next: next + 1 });
    out += text.slice(pos, end) + (newline < 0 ? "" : "\n");
    pos = next + 1;
  }
  const rowAt = (index) => {
    let low = 0;
    let high = rows.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (rows[middle].at <= index) low = middle;
      else high = middle - 1;
    }
    return rows[low];
  };
  const back = (start, end) => {
    const first = rowAt(start);
    const last = rowAt(end - 1);
    const from = start - first.at;
    const to = end - last.at;
    return [
      from < first.size ? first.pos + from : first.stop,
      to <= last.size ? last.pos + to : last.next,
    ];
  };
  return { text: out, back };
}

function toolFind(text, needle, overlap) {
  const found = [];
  if (!needle) return found;
  let at = text.indexOf(needle);
  while (at >= 0) {
    found.push([at, at + needle.length]);
    at = text.indexOf(needle, at + (overlap ? 1 : needle.length));
  }
  return found;
}

/** The [start, end] spans of `old`, by the strictest rule that finds any. */
function toolMatches(text, old, all) {
  const exact = toolFind(text, old, !all);
  if (exact.length) return exact;
  for (const trim of [false, true]) {
    const loose = toolLoosen(text, trim);
    const needle = toolLoosen(old, trim).text;
    // Blanks cut from the end of `old` still mean "the line ends here".
    const atLineEnd = trim && /[ \t]$/.test(old);
    const found = toolFind(loose.text, needle, !all).filter(
      ([, end]) =>
        !atLineEnd || end === loose.text.length || loose.text[end] === "\n",
    );
    if (found.length) return found.map(([a, b]) => loose.back(a, b));
  }
  return [];
}

function toolPairs(line) {
  const text = line.trim().slice(0, 200);
  const pairs = new Set();
  for (let i = 0; i < text.length; i++) pairs.add(text.slice(i, i + 2));
  return pairs;
}

/** The line of `text` most like the first written line of `old`. */
function toolNearest(text, old) {
  const wanted = toolPairs(toolLines(old).find((line) => line.trim()) ?? "");
  let best = { line: 1, score: -1, text: "" };
  toolLines(text).forEach((line, i) => {
    const pairs = toolPairs(line);
    let shared = 0;
    for (const pair of pairs) if (wanted.has(pair)) shared++;
    const score = shared / (pairs.size + wanted.size || 1);
    if (score > best.score) best = { line: i + 1, score, text: line };
  });
  return best;
}

/** New text takes the file's line ends when the file uses just one kind. */
function toolLineEnds(text, added) {
  if (!text.includes("\n")) return added;
  const unix = added.replace(/\r\n/g, "\n");
  if (!text.includes("\r\n")) return unix;
  return /(^|[^\r])\n/.test(text) ? added : unix.replace(/\n/g, "\r\n");
}

function toolApplyEdits(before, edits) {
  let text = before;
  edits.forEach(({ old_text: old, new_text: added, replace_all: all }, i) => {
    const fail = (why) => {
      throw new Error(
        `Edit ${i + 1} of ${edits.length}: ${why} Nothing was changed.`,
      );
    };
    const found = toolMatches(text, old, all);
    if (!found.length) {
      const near = toolNearest(text, old);
      fail(
        `old_text matches 0 places. The nearest is line ${near.line}: ${JSON.stringify(near.text.slice(0, 200))}. Read the file and copy the text exactly.`,
      );
    }
    if (found.length > 1 && !all) {
      const lines = found.slice(0, 10).map(([at]) => toolLineAt(text, at));
      fail(
        `old_text matches ${found.length} places (lines ${lines.join(", ")}${found.length > 10 ? ", ..." : ""}). Add surrounding lines to pick one, or set replace_all.`,
      );
    }
    const replacement = toolLineEnds(text, added);
    let out = "";
    let last = 0;
    for (const [start, end] of found) {
      out += text.slice(last, start) + replacement;
      last = end;
    }
    text = out + text.slice(last);
  });
  if (text === before) throw new Error("The edits change nothing.");
  return text;
}

function toolCleanPath(p) {
  const path = normalizePath(p);
  if (path === null)
    throw new Error(
      `${JSON.stringify(p.slice(0, 100))} is not a usable path. Use a path inside the project, like src/app.js.`,
    );
  return path;
}

function toolExisting(files, p) {
  const path = toolCleanPath(p);
  if (!hasFile(files, path))
    throw new Error(`There is no file ${path}. Use list_files to see them.`);
  return path;
}

function toolFree(files, path) {
  const clash = pathClash(files, path);
  if (clash) throw new Error(clash);
}

/** What a call would do; throws with a message for the model. */
function toolPlan(name, raw, files) {
  const { args, error } = parseToolArgs(name, raw);
  if (error) throw new Error(error);
  const plan = { args, title: name, path: null, before: "", after: "" };
  if (name === "write_file") {
    const path = toolCleanPath(args.path);
    const exists = hasFile(files, path);
    if (!exists) toolFree(files, path);
    return {
      ...plan,
      title: `${exists ? "Replace" : "Create"} ${path}`,
      path,
      before: exists ? files[path] : "",
      after: args.content,
      next: () => withFile(files, path, args.content),
      paths: [path],
    };
  }
  if (name === "rename_file") {
    const from = toolExisting(files, args.from);
    const to = toolCleanPath(args.to);
    toolFree(withoutFile(files, from), to);
    const next = renameFile(files, from, to);
    return {
      ...plan,
      title: `Rename ${from} to ${to}`,
      path: from,
      before: files[from],
      after: files[from],
      next: () => next,
      paths: [from, to],
    };
  }
  if (args.path == null) {
    if (name === "run_js")
      return { ...plan, title: "Run code", after: args.code };
    return plan;
  }
  const path = toolExisting(files, args.path);
  const before = files[path];
  const at = { ...plan, path, before, after: before, paths: [path] };
  if (name === "edit_file") {
    const after = toolApplyEdits(before, args.edits);
    const next = () => withFile(files, path, after);
    return { ...at, title: `Edit ${path}`, after, next };
  }
  if (name === "delete_file") {
    const next = () => withoutFile(files, path);
    return { ...at, title: `Delete ${path}`, after: "", next };
  }
  const verb = { run_js: "Run", check_file: "Check", read_file: "Read" }[name];
  return { ...at, title: `${verb} ${path}` };
}

/**
 * For the approval sheet: changes nothing. A new file has `before` "", a
 * deleted one `after` "". For run_js, `after` is the code that would run.
 */
export function previewTool(name, args, files) {
  try {
    const { title, path, before, after } = toolPlan(name, args, files);
    return { title, path, before, after };
  } catch (error) {
    return { error: error.message };
  }
}

function toolClip(text, hint) {
  if (text.length <= TOOL_MAX_RESULT) return text;
  const kept = TOOL_MAX_RESULT - TOOL_NOTE_ROOM;
  return `${text.slice(0, kept)}\n[... ${text.length - kept} characters left out. ${hint} ...]`;
}

function toolRead(text, path, { start_line: start = 1, end_line: end }) {
  if (!text) return `(${path} is empty)`;
  const lines = toolLines(text);
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  if (start > lines.length)
    throw new Error(`${path} has only ${lines.length} lines.`);
  if (end < start) throw new Error("end_line is before start_line.");
  const last = Math.min(end ?? lines.length, lines.length);
  const room = TOOL_MAX_RESULT - TOOL_NOTE_ROOM;
  let out = "";
  let line = start;
  let note = "";
  for (; line <= last; line++) {
    const row = `${out && "\n"}${line}| ${lines[line - 1]}`;
    if (out.length + row.length > room) {
      if (out) break;
      out = row.slice(0, room);
      note = `Line ${line} is too long and was cut. `;
      line++;
      break;
    }
    out += row;
  }
  if (line <= lines.length)
    note += `Shown up to line ${line - 1} of ${lines.length}. Read on with start_line=${line}.`;
  return note ? `${out}\n[${note.trim()}]` : out;
}

function toolDiff(baseline, files) {
  const parts = [];
  const paths = new Set([...Object.keys(baseline), ...Object.keys(files)]);
  for (const path of [...paths].sort()) {
    const had = Object.hasOwn(baseline, path);
    const has = Object.hasOwn(files, path);
    const before = had ? baseline[path] : "";
    const after = has ? files[path] : "";
    if (had && has && before === after) continue;
    const state = had ? (has ? "changed" : "deleted") : "new";
    parts.push(`=== ${path} (${state})`);
    for (const hunk of diffHunks(before, after)) {
      parts.push(`@@ -${hunk.oldStart} +${hunk.newStart} @@`);
      for (const { type, text } of hunk.lines) {
        const sign = { add: "+", del: "-" }[type] ?? " ";
        parts.push(sign + text.replace(/\r?\n$/, ""));
      }
    }
  }
  return parts.join("\n") || "No changes since the run began.";
}

async function toolSearch(files, { query, regex, glob }, searchRegex) {
  if (regex && typeof searchRegex !== "function")
    throw new Error(
      "Searching with a regex is not available here. Search for plain text.",
    );
  const search = regex ? searchRegex : searchFiles;
  const found = await search(files, query, { include: glob });
  if (found.error) throw new Error(found.error);
  const rows = found.hits.map(({ path, line, column, text }) => {
    const from = column > 200 ? column - 41 : 0;
    return `${path}:${line}:${column}: ${text.slice(from, from + 240)}`;
  });
  if (!rows.length) rows.push("No matches.");
  if (found.truncated)
    rows.push("[The search stopped early. Narrow the query or the glob.]");
  return rows.join("\n");
}

async function toolDispatch(name, raw, env) {
  if (toolRisk(name) === "write" && !env.writesAllowed)
    throw new Error(
      "Changing files is not allowed right now: the person has turned file changes off. Describe the change instead.",
    );
  const files = env.getFiles();
  const plan = toolPlan(name, raw, files);
  const { args, path } = plan;
  if (plan.next) {
    await env.setFiles(plan.next(), { tool: name, paths: plan.paths });
    return `Done: ${plan.title}.`;
  }
  const need = (hook) => {
    if (typeof env[hook] !== "function")
      throw new Error(`${name} is not available here.`);
    return env[hook];
  };
  if (name === "read_file") return toolRead(files[path], path, args);
  if (name === "list_files") {
    const matches = args.glob ? globMatcher(args.glob) : () => true;
    const paths = Object.keys(files).filter((p) => matches(p));
    return (
      paths
        .sort()
        .map((p) => `${p} (${files[p].length} characters)`)
        .join("\n") || "No files match."
    );
  }
  if (name === "search_files") return toolSearch(files, args, env.searchRegex);
  if (name === "view_diff") return toolDiff(env.baseline, files);
  if (name === "check_file") return need("checkFile")(path);
  if (name === "run_js")
    return need("runCode")({ path: path ?? undefined, code: args.code });
  if (name === "ask_user") return need("askUser")(args.question);
  return args.summary;
}

/**
 * Runs one call and resolves to text for the model; never rejects.
 * env.runCode({ path, code }), env.checkFile(path) and env.askUser(question)
 * give text. env.setFiles gets the new files and `{ tool, paths }`.
 * env.searchRegex(files, query, { include }) resolves to what searchFiles
 * returns; it must be able to stop, as a model can write an endless pattern.
 */
export async function runTool(name, args, env) {
  try {
    const hints = {
      list_files: "Use a narrower glob.",
      search_files: "Narrow the query or the glob.",
      view_diff: "Read the changed files with read_file and start_line.",
    };
    return toolClip(
      String(await toolDispatch(name, args, env)),
      (Object.hasOwn(hints, name) && hints[name]) ||
        "For a file, use read_file with start_line.",
    );
  } catch (error) {
    return toolClip(`Error: ${error?.message ?? error}`, "");
  }
}
