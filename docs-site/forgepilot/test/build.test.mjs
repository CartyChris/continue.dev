import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildHtml } from "../build.mjs";

const BUILD = fileURLToPath(new URL("../build.mjs", import.meta.url));
const SHIPPED = new URL(
  "../../public/forgepilot-local/index.html",
  import.meta.url,
);
const V2_PAGE =
  "79f6472d6a58e7cff381bb0c49b7f5a3956ec238587de25ce153e55014b7e5eb";
const TEMPLATE =
  "<style>\n/*__STYLES__*/\n</style>\n<script>\n/*__SCRIPT__*/\n</script>\n";

function source(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "forgepilot-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const all = {
    "template.html": TEMPLATE,
    "styles.css": "a {\n}\n",
    "ui/10-a.js": "let ui = 1;\n",
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const build = (t, files) => buildHtml(source(t, files));
const script = (html) => html.split("<script>\n")[1].split("\n</script>")[0];
const fails = (t, files, ...patterns) =>
  assert.throws(
    () => build(t, files),
    (error) => {
      for (const pattern of patterns) assert.match(error.message, pattern);
      return true;
    },
  );

test("indents styles and ui, leaves blank lines empty, joins by name", (t) => {
  const html = build(t, {
    "ui/20-b.js": "ui += `x\n\n  y`;\n",
    "ui/10-a.js": "let ui = 1;\n",
  });
  assert.equal(
    html,
    "<style>\n      a {\n      }\n</style>\n<script>\n" +
      "      let ui = 1;\n\n      ui += `x\n\n        y`;\n</script>\n",
  );
});

test("style parts follow styles.css in name order", (t) => {
  const html = build(t, {
    "styles/20-c.css": "c {\n\n}\n",
    "styles/10-b.css": "b {\n}\n",
    "styles/notes.txt": "not a style",
  });
  assert.equal(
    html.split("<script>")[0],
    "<style>\n      a {\n      }\n      b {\n      }\n      c {\n\n      }\n</style>\n",
  );
});

test("an include becomes the view's lines at the marker's indent", (t) => {
  const html = build(t, {
    "template.html":
      "<main>\n  <!--include views/a.html-->\n</main>\n" +
      `<!--include views/b.html-->\n${TEMPLATE}`,
    "views/a.html": "<!-- A: $& -->\n<p>\n\n  text\n</p>\n",
    "views/b.html": "<b></b>\n",
  });
  assert.equal(
    html.split("<style>")[0],
    "<main>\n  <!-- A: $& -->\n  <p>\n\n    text\n  </p>\n</main>\n<b></b>\n",
  );
});

test("missing, nested and unused views are errors naming the file", (t) => {
  const template = `<!--include views/a.html-->\n${TEMPLATE}`;
  fails(t, { "template.html": template }, /views\/a\.html/);
  fails(
    t,
    {
      "template.html": `${template}<!--include views/b.html-->\n`,
      "views/a.html": "<p></p>\n  <!--include views/b.html-->\n",
      "views/b.html": "<b></b>\n",
    },
    /views\/a\.html:2/,
  );
  // An include must have its line to itself, so this one is not used.
  fails(
    t,
    {
      "template.html": `<p><!--include views/b.html--></p>\n${TEMPLATE}`,
      "views/b.html": "<b></b>\n",
    },
    /views\/b\.html/,
  );
});

test("views may not hold scripts or styles", (t) => {
  for (const bad of ["<SCRIPT>", "<style>"])
    fails(
      t,
      {
        "template.html": `<!--include views/a.html-->\n${TEMPLATE}`,
        "views/a.html": `<p></p>\n${bad}\n`,
      },
      /views\/a\.html:2/,
    );
});

test("core comes first, in dependency order, without module syntax", (t) => {
  const html = build(t, {
    "core/a.mjs":
      'import { b } from "./b.mjs";\nimport {\n  c,\n  C,\n} from "./c.mjs";\n\n' +
      "export const a = () => b() + c;\n",
    "core/b.mjs":
      'import { c } from "./c.mjs";\nexport function b() {\n  return c;\n}\n',
    "core/c.mjs":
      "export const c = 1;\nexport class C {}\n" +
      "export async function later() {}\n",
  });
  assert.equal(
    script(html),
    "const c = 1;\nclass C {}\nasync function later() {}\n\n" +
      "function b() {\n  return c;\n}\n\n" +
      "const a = () => b() + c;\n\n      let ui = 1;",
  );
});

test("module syntax inside template literals and comments is text", (t) => {
  const text =
    'const starter = `\nimport x from "react";\nexport default x;\n' +
    "export const twice = 1;\n`;\n/*\nexport default 1;\n*/\n" +
    "const twice = 2;\n";
  assert.ok(build(t, { "core/a.mjs": text }).includes(text));
});

test("cycles and unknown imports are errors", (t) => {
  fails(
    t,
    {
      "core/a.mjs": 'import { b } from "./b.mjs";\nexport const a = 1;\n',
      "core/b.mjs": 'import { a } from "./a.mjs";\nexport const b = 1;\n',
    },
    /cycle/i,
    /a\.mjs.*b\.mjs/,
  );
  fails(
    t,
    { "core/a.mjs": 'import { b } from "./nope.mjs";\n' },
    /core\/a\.mjs:1/,
    /nope\.mjs/,
  );
});

for (const line of [
  "export default 1;",
  "export { x };",
  'export * from "./b.mjs";',
  "export let y = 1;",
  'import * as b from "./b.mjs";',
  'import { b as c } from "./b.mjs";',
  'import b from "./b.mjs";',
  'import "./b.mjs";',
  'import { readFile } from "node:fs";',
  'const later = () => import("./b.mjs");',
])
  test(`core rejects: ${line}`, (t) => {
    fails(
      t,
      {
        "core/a.mjs": `const x = 1;\n${line}\n`,
        "core/b.mjs": "export const b = 1;\n",
      },
      /core\/a\.mjs:2/,
    );
  });

test("HTML that would end the inline script is rejected everywhere", (t) => {
  for (const file of [
    "styles.css",
    "styles/10-b.css",
    "ui/10-a.js",
    "core/a.mjs",
  ])
    for (const bad of ["</SCRIPT", "<!--"])
      fails(t, { [file]: `/* */\n/* ${bad} */\n` }, new RegExp(`${file}:2`));
});

test("duplicate top-level names across core files name both files", (t) => {
  fails(
    t,
    {
      "core/a.mjs": "function helper() {}\n",
      "core/b.mjs": "export async function helper() {}\n",
    },
    /helper/,
    /core\/a\.mjs/,
    /core\/b\.mjs/,
  );
  const nested = "{\n  const inner = 1;\n}\n";
  build(t, { "core/a.mjs": nested, "core/b.mjs": nested });
});

test("replacement patterns and markers in sources stay literal", (t) => {
  const text = 'ui = "$& $1 $$ $` $\'";\n/*__STYLES__*/\n';
  const html = build(t, {
    "core/a.mjs": 'const c = "$&";\n',
    "ui/20-b.js": text,
  });
  assert.ok(html.includes('ui = "$& $1 $$ $` $\'";\n      /*__STYLES__*/\n'));
  assert.ok(html.includes('const c = "$&";'));
});

test("syntax errors name the source file and line", (t) => {
  const core = {
    "core/a.mjs": "export const a = 1;\n",
    "core/b.mjs":
      'import { a } from "./a.mjs";\n\nexport const b = a;\nlet = = 2;\n',
  };
  fails(t, core, /core\/b\.mjs:4/);
  fails(
    t,
    { "core/a.mjs": core["core/a.mjs"], "ui/20-b.js": "ui = 2;\n\nui = );\n" },
    /ui\/20-b\.js:3/,
  );
});

test("a template without both markers is an error", (t) => {
  fails(t, { "template.html": "<style>\n/*__STYLES__*/\n" }, /template/);
});

test("the CLI writes the page; --check only compares", (t) => {
  const root = mkdtempSync(join(tmpdir(), "forgepilot-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "forgepilot");
  const page = join(root, "public/forgepilot-local/index.html");
  cpSync(source(t), join(app, "src"), { recursive: true });
  cpSync(BUILD, join(app, "build.mjs"));
  const run = (...args) =>
    spawnSync(process.execPath, [join(app, "build.mjs"), ...args], {
      encoding: "utf8",
    });

  assert.equal(run("--check").status, 1);
  assert.equal(existsSync(page), false);
  assert.equal(run().status, 0);
  assert.equal(readFileSync(page, "utf8"), buildHtml(join(app, "src")));
  assert.equal(run("--check").status, 0);
  writeFileSync(page, "edited by hand");
  const stale = run("--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /out of date/);
  assert.equal(readFileSync(page, "utf8"), "edited by hand");
});

test("the shipped page is up to date", (t) => {
  // Starts by itself at the first build: only the v2.0 page is exempt.
  const hash = createHash("sha256").update(readFileSync(SHIPPED)).digest("hex");
  if (hash === V2_PAGE) return t.skip("still the v2.0 page; run build.mjs");
  const check = spawnSync(process.execPath, [BUILD, "--check"], {
    encoding: "utf8",
  });
  assert.equal(check.status, 0, check.stderr);
});
