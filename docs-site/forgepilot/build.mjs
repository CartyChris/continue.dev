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
const EXPORTABLE = /^export (?:const|class|function|async function)\b/;

const parses = (code) => {
  try {
    return Boolean(new vm.Script(code));
  } catch {
    return false;
  }
};
const indent = (lines) => lines.map((line) => line && `      ${line}`);

function readLines(srcDir, file) {
  const lines = readFileSync(join(srcDir, file), "utf8")
    .replace(/\n$/, "")
    .split("\n");
  lines.forEach((line, i) => {
    const bad = /<\/script|<!--/i.exec(line);
    if (bad)
      throw new Error(
        `${file}:${i + 1}: split "${bad[0]}", it breaks the page`,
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
  const dir = join(srcDir, "core");
  if (!existsSync(dir)) return [];
  const parts = new Map(
    readdirSync(dir)
      .filter((name) => name.endsWith(".mjs"))
      .sort()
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
  const content = {
    STYLES: indent(readLines(srcDir, "styles.css")).join("\n"),
    SCRIPT: script,
  };
  const template = readFileSync(join(srcDir, "template.html"), "utf8");
  const found = [];
  const html = template.replace(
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
