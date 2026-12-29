// Builds the single-file app from src/. Usage: node build.mjs [--check]
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const IMPORT = /^import \{([^}]*)\} from "\.\/([\w.-]+\.mjs)";(?=\n|$)/;
const DECLARATION =
  /^(export )?(?:(?:const|let|var|class) |(?:async )?function\*? ?)([\w$]+)/;
const INCLUDE = /^([ \t]*)<!--include (views\/[\w.-]+)-->$/gm;
const EXPORTABLE = /^export (?:const|class|function|async function)\b/;

const parses = (code) => {
  try {
    return Boolean(new vm.Script(code));
  } catch {
    return false;
  }
};
const indent = (lines, by = "      ") => lines.map((line) => line && by + line);

/** The sorted names in a folder of src/, none if there is no such folder. */
const list = (srcDir, folder) =>
  existsSync(join(srcDir, folder))
    ? readdirSync(join(srcDir, folder)).sort()
    : [];

function readLines(srcDir, file, banned = /<\/script|<!--/i) {
  const lines = readFileSync(join(srcDir, file), "utf8")
    .replace(/\n$/, "")
    .split("\n");
  lines.forEach((line, i) => {
    const bad = banned.exec(line);
    if (bad)
      throw new Error(
        `${file}:${i + 1}: "${bad[0]}" is not allowed, it breaks the page`,
      );
  });
  return lines;
}

/** Drops the module syntax of one core file, noting its imports and names. */
function readCore(srcDir, name) {
  const file = `core/${name}`;
  const lines = readLines(srcDir, file);
  const part = { file, name, imports: [], names: [], code: [], numbers: [] };
  const reject = (i, why) => {
    throw new Error(`${file}:${i + 1}: ${why}: ${lines[i].trim()}`);
  };
  lines.forEach((line, i) => {
    // `import(variable)` is fine: it loads code at run time, in the sandbox.
    if (/(?<![\w$.])import\s*\(\s*["'`]/.test(line))
      reject(i, "dynamic import is not allowed in core");
  });
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const declared = DECLARATION.exec(line);
    // A line starts a top-level statement only if all code before it parses:
    // this leaves template literals, comments and nested code alone.
    if (
      (declared || /^(?:import|export)\b/.test(line)) &&
      parses(part.code.join("\n"))
    ) {
      if (line.startsWith("import")) {
        const found = IMPORT.exec(lines.slice(i).join("\n"));
        if (!found || /\bas\b/.test(found[1]))
          reject(i, 'only `import { a } from "./x.mjs";` is allowed');
        part.imports.push({ name: found[2], line: i + 1 });
        i += found[0].split("\n").length - 1;
        continue;
      }
      if (line.startsWith("export") && !(declared && EXPORTABLE.test(line)))
        reject(i, "export only const, function or class declarations");
      part.names.push(declared[2]);
      if (declared[1]) line = line.slice(declared[1].length);
    }
    if (!line && !part.code.length) continue;
    part.code.push(line);
    part.numbers.push(i + 1);
  }
  return part;
}

function readAllCore(srcDir) {
  const parts = new Map(
    list(srcDir, "core")
      .filter((name) => name.endsWith(".mjs"))
      .map((name) => [name, readCore(srcDir, name)]),
  );
  const owners = new Map();
  for (const { file, names } of parts.values())
    for (const name of names) {
      if (owners.has(name))
        throw new Error(
          `top-level name "${name}" is in both ${owners.get(name)} and ${file}`,
        );
      owners.set(name, file);
    }
  const ordered = new Set();
  const visit = (part, path) => {
    if (path.includes(part.name))
      throw new Error(`import cycle: ${[...path, part.name].join(" -> ")}`);
    if (ordered.has(part)) return;
    for (const { name, line } of part.imports) {
      if (!parts.has(name))
        throw new Error(`${part.file}:${line}: no such core file: ${name}`);
      visit(parts.get(name), [...path, part.name]);
    }
    ordered.add(part);
  };
  for (const part of parts.values()) visit(part, []);
  return [...ordered];
}

function checkSyntax(code, origins) {
  try {
    new vm.Script(code, { filename: "forgepilot" });
  } catch (error) {
    const line = Number(/^forgepilot:(\d+)/.exec(error.stack)?.[1] ?? 1);
    const where = origins[Math.min(line, origins.length) - 1];
    throw new Error(`${where}: ${error.message}`, { cause: error });
  }
}

/** The template with its include lines replaced by the files in views/. */
function readTemplate(srcDir) {
  const unused = new Set(list(srcDir, "views").map((name) => `views/${name}`));
  const views = new Set(unused);
  const html = readFileSync(join(srcDir, "template.html"), "utf8").replace(
    INCLUDE,
    (_, by, file) => {
      if (!views.has(file))
        throw new Error(`template.html: no such view: ${file}`);
      unused.delete(file);
      const banned = /<(?:script|style)|^\s*<!--include .*/i;
      return indent(readLines(srcDir, file, banned), by).join("\n");
    },
  );
  if (unused.size)
    throw new Error(`not included by template.html: ${[...unused].join(", ")}`);
  return html;
}

export function buildHtml(srcDir) {
  const ui = readdirSync(join(srcDir, "ui"))
    .filter((name) => name.endsWith(".js"))
    .sort()
    .map((name) => {
      const file = `ui/${name}`;
      const code = indent(readLines(srcDir, file));
      return { file, code, numbers: code.map((_, i) => i + 1) };
    });
  const parts = [...readAllCore(srcDir), ...ui];
  const script = parts.map((part) => part.code.join("\n")).join("\n\n");
  checkSyntax(
    script,
    parts.flatMap(({ file, numbers }) =>
      // The extra entry is the blank line between two parts.
      [...numbers, numbers.at(-1)].map((number) => `${file}:${number}`),
    ),
  );
  const styles = list(srcDir, "styles")
    .filter((name) => name.endsWith(".css"))
    .map((name) => `styles/${name}`);
  const content = {
    STYLES: ["styles.css", ...styles]
      .flatMap((file) => indent(readLines(srcDir, file)))
      .join("\n"),
    SCRIPT: script,
  };
  const found = [];
  const html = readTemplate(srcDir).replace(
    /^\/\*__(STYLES|SCRIPT)__\*\/$/gm,
    (_, name) => {
      found.push(name);
      return content[name];
    },
  );
  if (found.join() !== "STYLES,SCRIPT")
    throw new Error(
      "template.html needs one STYLES and then one SCRIPT marker",
    );
  return html;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  const page = join(dirname(self), "../public/forgepilot-local/index.html");
  try {
    const html = buildHtml(join(dirname(self), "src"));
    if (!process.argv.includes("--check")) {
      mkdirSync(dirname(page), { recursive: true });
      writeFileSync(page, html);
    } else if (!existsSync(page) || readFileSync(page, "utf8") !== html)
      throw new Error(`${page} is out of date: run node ${self}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
