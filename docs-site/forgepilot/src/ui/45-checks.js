/* Workspace: checks for one file. None of them runs the file. */

/* ---------- JSON: where the first mistake is ---------- */
/** null when the text is valid JSON, else { line, message }. */
function wsJsonProblem(text) {
  let message = "";
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    message = error.message;
  }
  // Safari does not say where the mistake is, so read along to find it.
  const token =
    /([{}[\],:])|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  const space = /[ \t\r\n]*/y;
  const open = [];
  let want = "value";
  let at = 0;
  const problem = (why) => ({
    line: text.slice(0, at).split("\n").length,
    message: why,
  });
  for (;;) {
    space.lastIndex = at;
    space.test(text);
    at = space.lastIndex;
    if (at >= text.length)
      return problem(
        open.length ? `"${open.at(-1)}" is never closed.` : message,
      );
    token.lastIndex = at;
    const match = token.exec(text);
    if (!match)
      return problem(
        `This is not valid here: ${text.slice(at, at + 20).split("\n")[0]}`,
      );
    const [found, mark, string] = match;
    const top = open.at(-1);
    const closes =
      (mark === "}" && top === "{") || (mark === "]" && top === "[");
    if (want === "end") return problem("There is something after the end.");
    if (want === "colon") {
      if (mark !== ":") return problem("A colon is missing after the name.");
      want = "value";
    } else if (want === "after") {
      if (mark === ",") want = top === "{" ? "name" : "value";
      else if (closes) open.pop();
      else return problem("A comma or a closing bracket is missing.");
    } else if (closes && want.startsWith("first")) {
      open.pop();
      want = "after";
    } else if (want === "name" || want === "first name") {
      if (!string)
        return problem(
          closes
            ? "Remove the comma before the closing bracket."
            : 'A name in "double quotes" belongs here.',
        );
      want = "colon";
    } else if (mark === "{" || mark === "[") {
      open.push(mark);
      want = mark === "{" ? "first name" : "first value";
    } else if (mark) {
      return problem(
        closes
          ? "Remove the comma before the closing bracket."
          : `A value belongs here, not "${mark}".`,
      );
    } else want = "after";
    if (want === "after" && !open.length) want = "end";
    at += found.length;
  }
}

/* ---------- HTML: tags that are not closed ---------- */
const wsVoidTags = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(
    " ",
  ),
);
// These may be left open: the browser closes them.
const wsLooseTags = new Set(
  "html head body p li dt dd tr td th thead tbody tfoot colgroup option optgroup rp rt".split(
    " ",
  ),
);
const wsRawTags = new Set(["script", "style", "textarea", "title"]);
function wsHtmlProblems(text) {
  const problems = [];
  const open = [];
  const counts = new Map(); // tag -> how many of it are open
  const count = (tag, step = 0) => {
    const total = (counts.get(tag) ?? 0) + step;
    if (step) counts.set(tag, total);
    return total;
  };
  let line = 1;
  let counted = 0;
  const lineAt = (index) => {
    for (; counted < index; counted += 1) if (text[counted] === "\n") line += 1;
    return line;
  };
  const lower = text.toLowerCase();
  let at = text.indexOf("<");
  while (at >= 0 && problems.length < 20) {
    if (text.startsWith("<!" + "--", at)) {
      const end = text.indexOf("--" + ">", at + 4);
      if (end < 0) {
        problems.push({
          line: lineAt(at),
          message: "A comment is never closed.",
        });
        break;
      }
      at = text.indexOf("<", end + 3);
      continue;
    }
    const name = /^<(\/?)([a-z][^\s/>]*)/i.exec(text.slice(at, at + 80));
    if (!name) {
      at = text.indexOf("<", at + 1);
      continue;
    }
    // To the end of the tag, past any > inside quotes.
    let end = at + name[0].length;
    let quote = "";
    while (end < text.length && (quote || text[end] !== ">")) {
      if (quote) {
        if (text[end] === quote) quote = "";
      } else if (/["']/.test(text[end]) && /[=\s]/.test(text[end - 1]))
        quote = text[end];
      end += 1;
    }
    const here = lineAt(at);
    const tag = name[2].toLowerCase();
    if (end >= text.length) {
      problems.push({
        line: here,
        message: `The tag <${tag}> has no closing > or quote.`,
      });
      return problems;
    }
    const drawing = count("svg") + count("math") > 0;
    if (name[1]) {
      if (!count(tag)) {
        // </p> and </br> without a start make an element of their own.
        if (!wsLooseTags.has(tag))
          problems.push({ line: here, message: `</${tag}> closes nothing.` });
      } else {
        const index = open.findLastIndex((item) => item.tag === tag);
        for (const [i, item] of open.splice(index).entries()) {
          count(item.tag, -1);
          if (i && !wsLooseTags.has(item.tag))
            problems.push({
              line: item.line,
              message: `<${item.tag}> is not closed before </${tag}>.`,
            });
        }
      }
    } else if (
      !wsVoidTags.has(tag) &&
      !((drawing || tag === "svg") && text[end - 1] === "/")
    ) {
      if (wsRawTags.has(tag) && !drawing) {
        const close = lower.indexOf(`</${tag}`, end);
        if (close < 0) {
          problems.push({ line: here, message: `<${tag}> is never closed.` });
          return problems;
        }
        end = text.indexOf(">", close);
        if (end < 0) break;
      } else {
        open.push({ tag, line: here });
        count(tag, 1);
      }
    }
    at = text.indexOf("<", end);
  }
  for (const item of open)
    if (!wsLooseTags.has(item.tag) && problems.length < 20)
      problems.push({
        line: item.line,
        message: `<${item.tag}> is never closed.`,
      });
  return problems.sort((a, b) => a.line - b.line);
}

/* ---------- CSS: braces ---------- */
function wsCssProblems(text) {
  const open = [];
  let line = 1;
  for (const [found] of text.matchAll(
    /\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|[{}\n]/g,
  )) {
    if (found === "{") open.push(line);
    else if (found === "}" && open.pop() === undefined)
      return [{ line, message: "} closes nothing." }];
    line += found.split("\n").length - 1;
  }
  return open.map((from) => ({ line: from, message: "{ is never closed." }));
}

/* ---------- JavaScript ---------- */
/** A module as the body of a function, with every line where it was. */
function wsAsFunctionBody(text) {
  const blank = (found) => found.replace(/[^\n]/g, "");
  return text
    .replace(/^#!.*/, "")
    .replace(
      /^([ \t]*)import\b(?!\s*[(.])[^;"'`()]*(["'])[^"'\n]*\2(?:\s*with\s*\{[^}]*\})?[ \t]*;?/gm,
      blank,
    )
    .replace(
      /^([ \t]*)export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})(?:\s*from\s*(["'])[^"'\n]*\2)?[ \t]*;?/gm,
      blank,
    )
    .replace(/^([ \t]*)export\s+default\b/gm, "$1const default_export =")
    .replace(
      /^([ \t]*)export(\s+)(?=(?:const|let|var|function|class|async)\b)/gm,
      "$1$2",
    )
    .replace(/\bimport\.meta\b/g, "import_meta");
}
/** Code for the sandbox: it compiles the text and never calls it. The errors
    go uncaught on purpose, since only then does every browser give the line. */
function wsSyntaxProbe(text) {
  const strict = /^[ \t]*(?:import|export)\b/m.test(text);
  const body = (strict ? '"use strict";' : "") + wsAsFunctionBody(text);
  // No quote may stay as it is: the planner would look for imports in it.
  const literal = JSON.stringify(body).replace(/'/g, "\\u0027");
  return `const Compiled = (async () => {}).constructor;
const compile = (text) => new Promise((resolve) => {
  let found = null;
  const seen = (event) => {
    event.preventDefault();
    found = { message: String(event.message), line: Number(event.lineno) || 0 };
  };
  addEventListener("error", seen);
  setTimeout(() => {
    setTimeout(() => {
      removeEventListener("error", seen);
      resolve(found);
    }, 0);
    new Compiled(text);
  }, 0);
});
const found = await compile(${literal});
let line = 0;
if (found && found.line) {
  // Each browser counts the wrapper differently: measure with a known mistake.
  const known = await compile("\\n\\n) (");
  if (known && known.line) line = found.line - known.line + 3;
}
export default JSON.stringify(found && { message: found.message, line });
`;
}

/* ---------- one file ---------- */
const wsProblemText = ({ path, line, message }) =>
  `${path}${line ? ` line ${line}` : ""}: ${message}`;
async function wsFindProblems(path, text) {
  if (/\.(m?js|cjs)$/i.test(path)) {
    const result = await wsRunFrame({ code: wsSyntaxProbe(text) });
    if (result.error)
      return { failed: `${path} could not be checked: ${result.error}` };
    let found = null;
    try {
      found = JSON.parse(result.value);
    } catch (_) {
      return { failed: `${path} could not be checked. Try again.` };
    }
    if (!found) return { problems: [] };
    const message = String(found.message)
      .replace(/^(Uncaught )?(SyntaxError: )?/, "")
      .slice(0, 500);
    const last = text.split("\n").length;
    const line = found.line > 0 ? Math.min(found.line, last) : null;
    return { problems: [{ line, message }] };
  }
  if (/\.(json|webmanifest)$/i.test(path)) {
    const problem = wsJsonProblem(text);
    return { problems: problem ? [problem] : [] };
  }
  if (/\.(html?|svg)$/i.test(path)) return { problems: wsHtmlProblems(text) };
  if (/\.css$/i.test(path)) return { problems: wsCssProblems(text) };
  return { failed: "No check for this kind of file." };
}
/** Look for mistakes in a file; resolves to a text for the person or model. */
async function checkFile(wanted) {
  const path = normalizePath(wanted);
  const text = path && readFile(state.files, path);
  if (text == null) return `There is no file named ${wanted}.`;
  const { failed, problems } = await wsFindProblems(path, text);
  if (failed) return failed;
  // The file may have changed while it was checked.
  if (readFile(state.files, path) === text)
    wsSetProblems("check", path, problems);
  return problems.length
    ? problems.map((item) => wsProblemText({ path, ...item })).join("\n")
    : `${path}: no problems found.`;
}
