import test from "node:test";
import assert from "node:assert/strict";
import { parseYaml, toYaml } from "../src/core/yaml.mjs";

const same = (text, value) => assert.deepEqual(parseYaml(text), value, text);

test("a Continue config", () => {
  same(
    `# my config
---
name: My Assistant
version: 1.0.0
schema: v1

models:
  - name: GPT # the good one
    provider: openai
    model: gpt-4o
    apiKey: \${{ secrets.OPENAI_KEY }}
    roles: [chat, "edit", 'apply']
    defaultCompletionOptions: { temperature: 0.4, maxTokens: 2048 }
  -
    name: Local
    apiBase: http://127.0.0.1:11434
rules:
- Be brief
- "Say: hi"
- name: long
  rule: |
    Line one

      indented # not a comment
    Line two
docs: []
empty:
`,
    {
      name: "My Assistant",
      version: "1.0.0",
      schema: "v1",
      models: [
        {
          name: "GPT",
          provider: "openai",
          model: "gpt-4o",
          apiKey: "${{ secrets.OPENAI_KEY }}",
          roles: ["chat", "edit", "apply"],
          defaultCompletionOptions: { temperature: 0.4, maxTokens: 2048 },
        },
        { name: "Local", apiBase: "http://127.0.0.1:11434" },
      ],
      rules: [
        "Be brief",
        "Say: hi",
        {
          name: "long",
          rule: "Line one\n\n  indented # not a comment\nLine two\n",
        },
      ],
      docs: [],
      empty: null,
    },
  );
});

test("scalars", () => {
  same(
    "[1, -2, +3, 1.5, 1e3, .5, 0x1F, 0o17, true, False, null, ~, yes, 1.2.3, a#b]",
    [
      1,
      -2,
      3,
      1.5,
      1000,
      0.5,
      31,
      15,
      true,
      false,
      null,
      null,
      "yes",
      "1.2.3",
      "a#b",
    ],
  );
  same("'it''s'", "it's");
  same('"a\\n\\t\\x41\\u00e9\\U0001F4E6\\/"', "a\n\tAé📦/");
  same('"1"', "1");
  same("plain", "plain");
  same("", null);
  same("# only a comment\n", null);
  same("a: .inf\nb: -.inf", { a: Infinity, b: -Infinity });
  assert.ok(Number.isNaN(parseYaml(".nan")));
  same("k: v   # c\r\nk2: 'x' # d\r\n", { k: "v", k2: "x" });
});

test("nesting and flow over several lines", () => {
  same("- - a\n  - b\n-\n  - c", [["a", "b"], ["c"]]);
  same("a:\n  b:\n    c: 1\n  d: 2\ne: 3", { a: { b: { c: 1 }, d: 2 }, e: 3 });
  same("a: [\n  1, # one\n  {b: c, d},\n]\ne: f", {
    a: [1, { b: "c", d: null }],
    e: "f",
  });
  same('{"a":1, b: [], c: {}}', { a: 1, b: [], c: {} });
  same("a: one\n  two\n\n  three\nb: 1", { a: "one two\nthree", b: 1 });
  same('a: "one\n  two\n\n  three"', { a: "one two\nthree" });
  same('"quoted key": 1\n2: two', { "quoted key": 1, 2: "two" });
  same("a:\n  text below", { a: "text below" });
});

test("block scalars", () => {
  same("|\n a\n b\n", "a\nb\n");
  same("a: |-\n  x\n\nb: |+\n  y\n\nc: |\n  z\n\n\n", {
    a: "x",
    b: "y\n\n",
    c: "z\n",
  });
  same("a: >\n  one\n  two\n\n  three\n    code\n  four\n", {
    a: "one two\nthree\n  code\nfour\n",
  });
  same("a: >-\n  one\n  two", { a: "one two" });
  same("a: |2\n    x\n  y\n", { a: "  x\ny\n" });
  same("- |\n  # text\n  --- \n- b", ["# text\n--- \n", "b"]);
  same("a: |\nb: 1", { a: "", b: 1 });
});

test("unsupported or broken input is refused with its line number", () => {
  const bad = [
    ["a: 1\nb: &x 2", 2, /anchor/i],
    ["a: 1\n\nb: *x", 3, /alias/i],
    ["a: !!str 1", 1, /tag/i],
    ["a:\n  <<: b", 2, /merge/i],
    ["? a\n: b", 1, /key/i],
    ["a: 1\na: 2", 2, /twice/i],
    ["a: 1\n   b: 2", 2, /./],
    ["a:\n    b: 1\n  c: 2", 3, /indent/i],
    ["a:\n\tb: 1", 2, /tab/i],
    ["a: [1, 2", 1, /closed/i],
    ['x: 1\na: "abc', 2, /closed/i],
    ["a: 'x' y", 1, /after/i],
    ["a: b: c", 1, /quotes/i],
    ["a: 1\nnonsense", 2, /./],
    ["a: 1\n- b", 2, /./],
    ["- a\nb: 1", 2, /./],
    ["a: 1\n---\nb: 2", 2, /document/i],
    ["a: `x`", 1, /quotes/i],
    ['a: "\\q"', 1, /escape/i],
    ["[a,,b]", 1, /./],
    ["__proto__: {x: 1}", 1, /__proto__/],
    ['a: {"__proto__": {x: 1}}', 1, /__proto__/],
  ];
  for (const [text, line, message] of bad)
    assert.throws(
      () => parseYaml(text),
      (e) => {
        assert.match(e.message, new RegExp(`line ${line}\\b`), text);
        assert.match(e.message, message, text);
        return true;
      },
      text,
    );
  assert.equal({}.x, undefined);
});

test("hostile nesting fails cleanly instead of overflowing", () => {
  for (const text of [
    "[".repeat(1e5),
    "- ".repeat(1e4) + "a",
    "{a: ".repeat(1e5),
  ])
    assert.throws(() => parseYaml(text), /deep/i);
  const loop = {};
  loop.loop = loop;
  assert.throws(() => toYaml(loop), /deep/i);
});

test("names like constructor are ordinary keys", () => {
  const out = parseYaml("constructor: 1\ntoString: 2");
  assert.deepEqual(Object.entries(out), [
    ["constructor", 1],
    ["toString", 2],
  ]);
});

test("toYaml is readable", () => {
  assert.equal(
    toYaml({
      name: "x",
      list: [{ a: 1, b: ["c"] }, "yes", "1"],
      text: "a\nb\n",
      gone: undefined,
      none: [],
    }),
    `name: x
list:
  - a: 1
    b:
      - c
  - "yes"
  - "1"
text: |
  a
  b
none: []
`,
  );
});

test("round trip of random values", () => {
  let seed = 7;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * n);
  };
  const bits = [
    "a",
    "Z",
    "0",
    "1",
    " ",
    "  ",
    "\n",
    "\n\n",
    "\t",
    ":",
    ": ",
    "#",
    " #",
    "-",
    "- ",
    "---",
    "...",
    "'",
    '"',
    "\\",
    "{",
    "}",
    "[",
    "]",
    ",",
    "&",
    "*",
    "!",
    "|",
    ">",
    "%",
    "@",
    "`",
    "?",
    "~",
    "null",
    "true",
    "<<",
    "é",
    "📦",
    "\r",
    "\u0000",
    "\u0085",
    "\u00a0",
    "\u2028",
    "\ufeff",
    "\ud800",
    "=",
  ];
  const str = () =>
    Array.from({ length: rand(6) }, () => bits[rand(bits.length)]).join("");
  const numbers = [0, -0, 1, -1.5, 1e21, 1e-7, Infinity, -Infinity, NaN, 42];
  const value = (depth) => {
    const kind = rand(depth > 4 ? 4 : 7);
    if (kind < 2) return str();
    if (kind === 2) return numbers[rand(numbers.length)];
    if (kind === 3) return [true, false, null][rand(3)];
    if (kind < 6)
      return Array.from({ length: rand(4) }, () => value(depth + 1));
    return Object.fromEntries(
      Array.from({ length: rand(4) }, () => [str(), value(depth + 1)]),
    );
  };
  for (let i = 0; i < 5000; i++) {
    const v = value(0);
    const text = toYaml(v);
    assert.deepEqual(parseYaml(text), v, JSON.stringify(text));
    assert.deepEqual(parseYaml(JSON.stringify(text)), text);
  }
});

test("long hostile lines do not hang the page", () => {
  const spaces = " ".repeat(2e5);
  const started = performance.now();
  assert.equal(parseYaml(`a: x${spaces}y`).a.length, 2e5 + 2);
  assert.equal(parseYaml(`a${spaces}b: 1`)[`a${spaces}b`], 1);
  assert.equal(parseYaml(`a: [${"1,\n".repeat(1e5)}]`).a.length, 1e5);
  parseYaml(`a: "${"x\n ".repeat(1e5)}"`);
  assert.ok(performance.now() - started < 3000);
});
