import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { highlightCode, languageOf } from "../src/core/highlight.mjs";

const LANGS = (
  "js ts jsx tsx java c cpp cs go rust swift kotlin php dart python ruby " +
  "shell html xml css json yaml sql markdown unknown"
).split(" ");

function textOf(html) {
  const text = html.replace(/<span class="tok-[kscnft]">|<\/span>/g, "");
  assert.doesNotMatch(text, /[<>"']/, "unescaped output");
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

const tokens = (code, lang) =>
  [...highlightCode(code, lang).matchAll(/tok-(.)">(.*?)<\/span>/gs)].map(
    (m) => `${m[1]}:${textOf(m[2])}`,
  );

test("js tokens", () => {
  assert.deepEqual(
    tokens("const a = foo(1.5, 'x\\'y'); // hi\n/* b\n */ `t\n${a}`", "js"),
    ["k:const", "f:foo", "n:1.5", "s:'x\\'y'", "c:// hi", "c:/* b\n */"].concat(
      "s:`t\n${a}`",
    ),
  );
  assert.deepEqual(tokens("map.delete(x)", "js"), ["f:delete"]);
  assert.deepEqual(tokens("'open\nlet x", "js"), ["s:'open", "k:let"]);
  assert.deepEqual(tokens("constructor __proto__ a1", "js"), []);
});

test("other C-like languages", () => {
  assert.deepEqual(tokens("fn f<'a>(x: &'a str) { 'c' }", "rust"), [
    "k:fn",
    "k:str",
    "s:'c'",
  ]);
  assert.deepEqual(tokens('val s = """a\n"b" """', "kotlin"), [
    "k:val",
    's:"""a\n"b" """',
  ]);
  assert.deepEqual(tokens("#include <a.h>\nint x;", "c"), [
    "k:#include",
    "k:int",
  ]);
  assert.deepEqual(tokens("# note\necho 1;", "php"), [
    "c:# note",
    "k:echo",
    "n:1",
  ]);
});

test("hash-comment languages", () => {
  assert.deepEqual(tokens('def f(x):  # c\n  """d\n"q" """', "python"), [
    "k:def",
    "f:f",
    "c:# c",
    's:"""d\n"q" """',
  ]);
  assert.deepEqual(tokens("if [ $# -gt 0 ]; then # c", "shell"), [
    "k:if",
    "n:0",
    "k:then",
    "c:# c",
  ]);
  assert.deepEqual(tokens("def go\n  1 # c\nend", "ruby"), [
    "k:def",
    "n:1",
    "c:# c",
    "k:end",
  ]);
});

test("html with embedded script and style", () => {
  const close = "</scr" + "ipt>";
  const open = "<!" + "--";
  assert.deepEqual(
    tokens(`${open} c --><a href="x" b>t</a><script>let y${close}`, "html"),
    [
      `c:${open} c -->`,
      "t:<a",
      "t:href",
      's:"x"',
      "t:b",
      "t:>",
      "t:</a",
      "t:>",
      "t:<script",
      "t:>",
      "k:let",
      "t:</scr" + "ipt",
      "t:>",
    ],
  );
});

test("data languages", () => {
  assert.deepEqual(tokens('{"a" : ["b", -1.5e3, true]}', "json"), [
    't:"a"',
    's:"b"',
    "n:-1.5e3",
    "k:true",
  ]);
  assert.deepEqual(tokens("a-b: 'x' # c\nurl: http://x\n", "yaml"), [
    "t:a-b",
    "s:'x'",
    "c:# c",
    "t:url",
  ]);
  assert.deepEqual(tokens("SELECT 1 FROM t -- c", "sql"), [
    "k:SELECT",
    "n:1",
    "k:FROM",
    "c:-- c",
  ]);
  assert.deepEqual(tokens("a { color: #fff; top: 2px } /* c */", "css"), [
    "t:color",
    "n:#fff",
    "t:top",
    "n:2px",
    "c:/* c */",
  ]);
});

test("unknown languages and markdown are escaped text", () => {
  for (const lang of ["nope", "", undefined, "__proto__", "markdown"])
    assert.equal(highlightCode("if <b>", lang), "if &lt;b&gt;");
  assert.equal(
    highlightCode("let", " JavaScript "),
    highlightCode("let", "js"),
  );
});

test("property: text content always survives", () => {
  const samples = ["", "\r\n\u0000\u{1F600}é"];
  for (const dir of ["../src/core/", "./"])
    for (const name of readdirSync(new URL(dir, import.meta.url)))
      if (name.endsWith(".mjs"))
        samples.push(
          readFileSync(new URL(dir + name, import.meta.url), "utf8"),
        );
  const bits =
    "< > & \" ' ` / * # - ! \\ \n \r \t { } ( ) : ; @ $ . = é \u{1F600} a 1 if " +
    "\"\"\" ''' /* */ // -- <a </a <script> </scr" +
    "ipt> <style> <!" +
    "-- --> let 0x1F 'a' #fff";
  const parts = [...bits.split(" "), " "];
  let s = 5;
  const rand = (n) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * n);
  };
  for (let i = 0; i < 400; i++)
    samples.push(
      Array.from({ length: rand(40) }, () => parts[rand(parts.length)]).join(
        "",
      ),
    );
  for (const lang of LANGS)
    for (const code of samples)
      assert.equal(textOf(highlightCode(code, lang)), code, lang);
});

test("pathological input is linear", () => {
  const families = "js rust kotlin c css json yaml sql html python".split(" ");
  for (const unit of [
    ...['"', "'", "`", "/*", "/", "#", "<a ", "<", "<!" + "--", "a", "1", "-"],
    ...[
      "<script>",
      "<style>",
      '"a" ',
      "a: ",
      " ",
      "\\",
      '"""x',
      "@",
      "a (",
      "'\\",
    ],
  ]) {
    const code = unit.repeat(Math.ceil(100_000 / unit.length));
    for (const lang of families) {
      const start = performance.now();
      highlightCode(code, lang);
      const ms = performance.now() - start;
      assert.ok(ms < 1000, `${lang} ${JSON.stringify(unit)}: ${ms} ms`);
    }
  }
});

test("languageOf", () => {
  const cases = {
    "src/a.js": "js",
    "a.mjs": "js",
    "a.TSX": "tsx",
    "a.d.ts": "ts",
    "x/y.py": "python",
    "a.sh": "shell",
    "a.yml": "yaml",
    "a.htm": "html",
    "a.svg": "xml",
    "a.md": "markdown",
    "a.rs": "rust",
    "a.hpp": "cpp",
    "dir.js/readme": "",
    "a.constructor": "",
    "a.python": "",
    noext: "",
    "": "",
  };
  for (const [path, lang] of Object.entries(cases))
    assert.equal(languageOf(path), lang, path);
});
