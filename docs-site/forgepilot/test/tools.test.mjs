import test from "node:test";
import assert from "node:assert/strict";
import {
  TOOL_DEFS,
  parseToolArgs,
  previewTool,
  runTool,
  toolRisk,
  toolsFor,
} from "../src/core/tools.mjs";

const names = (defs) => defs.map((def) => def.function.name).sort();

function makeEnv(files, extra = {}) {
  const env = {
    files,
    infos: [],
    baseline: files,
    writesAllowed: true,
    getFiles: () => env.files,
    setFiles: (next, info) => {
      env.files = next;
      env.infos.push(info);
    },
    ...extra,
  };
  return env;
}

const edit = (content, edits) =>
  previewTool("edit_file", { path: "a", edits }, { a: content });

test("tool lists by mode, and risks", () => {
  assert.equal(TOOL_DEFS.length, 12);
  assert.deepEqual(names(toolsFor("agent")), names(TOOL_DEFS));
  assert.deepEqual(names(toolsFor("plan")), [
    "ask_user",
    "finish",
    "list_files",
    "read_file",
    "search_files",
    "view_diff",
  ]);
  assert.deepEqual(toolsFor("chat"), []);
  assert.deepEqual(toolsFor("constructor"), []);
  assert.equal(toolRisk("read_file"), "read");
  assert.equal(toolRisk("delete_file"), "write");
  assert.equal(toolRisk("run_js"), "run");
  assert.equal(toolRisk("finish"), "talk");
  assert.equal(toolRisk("__proto__"), "run");
});

test("parseToolArgs accepts good arguments", () => {
  assert.deepEqual(parseToolArgs("read_file", '{"path":"a","start_line":2}'), {
    args: { path: "a", start_line: 2 },
  });
  assert.deepEqual(parseToolArgs("list_files", ""), { args: {} });
  assert.deepEqual(parseToolArgs("list_files", '{"glob":null}'), { args: {} });
  assert.deepEqual(parseToolArgs("write_file", { path: "a", content: "" }), {
    args: { path: "a", content: "" },
  });
});

test("parseToolArgs explains bad arguments and never throws", () => {
  for (const [name, raw, pattern] of [
    ["write_file", '{"path":"a","conte', /not valid JSON/],
    ["write_file", "[]", /object/],
    ["write_file", "null", /object/],
    ["write_file", '{"path":"a"}', /"content"/],
    ["write_file", '{"path":"a","text":"x"}', /"content".*"text"/],
    ["write_file", '{"path":1,"content":""}', /"path" must be a string/],
    ["read_file", '{"path":"a","start_line":"2"}', /start_line.*integer/],
    ["read_file", '{"path":"a","start_line":0}', /start_line.*at least 1/],
    ["edit_file", '{"path":"a","edits":{}}', /"edits" must be an array/],
    ["edit_file", '{"path":"a","edits":[]}', /"edits".*empty/],
    ["edit_file", '{"path":"a","edits":[1]}', /edits\[0\].*object/],
    [
      "edit_file",
      '{"path":"a","edits":[{"old_text":"x"}]}',
      /edits\[0\]\.new_text/,
    ],
    [
      "edit_file",
      '{"path":"a","edits":[{"old_text":"","new_text":"x"}]}',
      /old_text.*empty/,
    ],
    ["run_js", "{}", /path.*code/],
    ["nope", "{}", /Unknown tool.*read_file/],
    ["__proto__", "{}", /Unknown tool/],
    [undefined, undefined, /Unknown tool/],
    ["read_file", '{"__proto__":{"path":"a"}}', /"path"/],
  ]) {
    const result = parseToolArgs(name, raw);
    assert.match(result.error ?? "", pattern, `${name} ${raw}`);
    assert.equal(result.args, undefined);
  }
});

test("previewTool shows writes without doing them", () => {
  const files = Object.freeze({ "a.js": "1", "b.js": "2" });
  const show = (name, args) => previewTool(name, args, files);
  const created = show("write_file", { path: "./n.js", content: "x" });
  assert.equal(created.path, "n.js");
  assert.equal(created.before, "");
  assert.equal(created.after, "x");
  assert.match(created.title, /Create n\.js/);
  assert.equal(show("write_file", { path: "a.js", content: "x" }).before, "1");
  const deleted = show("delete_file", { path: "a.js" });
  assert.deepEqual([deleted.before, deleted.after], ["1", ""]);
  assert.match(
    show("rename_file", { from: "a.js", to: "c.js" }).title,
    /a\.js.*c\.js/,
  );
  assert.equal(show("run_js", { path: "a.js" }).after, "1");
  assert.equal(show("run_js", { code: "2+2" }).after, "2+2");
  for (const [name, args] of [
    ["write_file", { path: "../../x", content: "" }],
    ["write_file", { path: "__proto__", content: "" }],
    ["write_file", { path: "a/constructor", content: "" }],
    ["write_file", {}],
    ["delete_file", { path: "gone" }],
    ["rename_file", { from: "a.js", to: "b.js" }],
    ["rename_file", { from: "a.js", to: "../b" }],
    ["run_js", { path: "gone.js" }],
    ["nope", {}],
  ])
    assert.ok(show(name, args).error, `${name} ${JSON.stringify(args)}`);
});

test("edit_file: exact, ordered, all or nothing", () => {
  assert.equal(
    edit("a b c", [
      { old_text: "b", new_text: "$& d" },
      { old_text: "d c", new_text: "e" },
    ]).after,
    "a $& e",
  );
  assert.equal(
    edit("x x x", [{ old_text: "x", new_text: "xx", replace_all: true }]).after,
    "xx xx xx",
  );
  const failed = edit("a b", [
    { old_text: "a", new_text: "z" },
    { old_text: "missing", new_text: "" },
  ]);
  assert.match(failed.error, /Edit 2 of 2/);
  assert.equal(failed.after, undefined);
  assert.ok(edit("a", [{ old_text: "a", new_text: "a" }]).error);
});

test("edit_file: count and nearest line on a failed match", () => {
  const many = edit("foo\nbar\nfoo", [{ old_text: "foo", new_text: "" }]);
  assert.match(many.error, /2 (places|times).*1, 3/);
  const none = edit("alpha\nconst total = 1;\nomega", [
    { old_text: "const totl = 1;", new_text: "" },
  ]);
  assert.match(none.error, /0 (places|times).*line 2/s);
  assert.ok(edit("", [{ old_text: "x", new_text: "" }]).error);
  assert.match(edit("aaa", [{ old_text: "aa", new_text: "" }]).error, /2/);
});

test("edit_file: line endings and trailing whitespace are forgiven", () => {
  assert.equal(
    edit("a\r\nb\r\nc\r\n", [{ old_text: "a\nb\n", new_text: "x\ny\nz\n" }])
      .after,
    "x\r\ny\r\nz\r\nc\r\n",
  );
  assert.equal(
    edit("a\nb\nc", [{ old_text: "a\r\nb", new_text: "x\r\ny" }]).after,
    "x\ny\nc",
  );
  assert.equal(
    edit("a;  \nb;\t\nc", [{ old_text: "a;\nb;\n", new_text: "x\n" }]).after,
    "x\nc",
  );
  assert.equal(
    edit("  if (a) {\n  }\n", [
      { old_text: "  if (a) {  \n  }", new_text: "  z" },
    ]).after,
    "  z\n",
  );
  // An exact match wins over a looser one.
  assert.equal(
    edit("a \nb\na\nb", [{ old_text: "a\nb", new_text: "x" }]).after,
    "a \nb\nx",
  );
  // Trimming must not turn "foo " into a match inside "foobar".
  assert.match(
    edit("foobar", [{ old_text: "foo ", new_text: "" }]).error,
    /0 /,
  );
});

test("read_file numbers lines and pages long files", async () => {
  const env = makeEnv({
    "a.js": "one\r\ntwo\nthree\n",
    big: Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join("\n"),
    wide: "w".repeat(50000) + "\nend",
    empty: "",
  });
  const read = (args) => runTool("read_file", args, env);
  assert.equal(await read({ path: "a.js" }), "1| one\n2| two\n3| three");
  assert.match(
    await read({ path: "a.js", start_line: 2, end_line: 2 }),
    /^2\| two\n.*start_line=3/,
  );
  assert.match(
    await read({ path: "a.js", start_line: 9 }),
    /^Error: .*3 lines/,
  );
  assert.match(await read({ path: "empty" }), /empty/);
  assert.match(await read({ path: "nope" }), /^Error: /);
  assert.match(await read({ path: "../../x" }), /^Error: /);
  let start = 1;
  let seen = 0;
  while (start) {
    const page = await read({ path: "big", start_line: start });
    assert.ok(page.length <= 16000);
    for (const row of page.split("\n")) {
      const match = /^(\d+)\| line (\d+)$/.exec(row);
      if (!match) continue;
      assert.equal(match[1], match[2]);
      assert.equal(Number(match[1]), ++seen);
    }
    start = Number(/start_line=(\d+)/.exec(page)?.[1] ?? 0);
  }
  assert.equal(seen, 5000);
  const wide = await read({ path: "wide" });
  assert.ok(wide.length <= 16000);
  assert.match(wide, /start_line=2/);
});

test("list, search and view_diff", async () => {
  const env = makeEnv({ "a.js": "x\ny\n", "b/c.css": "x" });
  assert.match(await runTool("list_files", {}, env), /a\.js.*\n.*b\/c\.css/);
  assert.doesNotMatch(
    await runTool("list_files", { glob: "*.js" }, env),
    /css/,
  );
  assert.match(
    await runTool("search_files", { query: "y" }, env),
    /a\.js:2:1: y/,
  );
  assert.match(await runTool("search_files", { query: "q" }, env), /No match/);
  assert.match(await runTool("view_diff", {}, env), /No changes/);
  await runTool("write_file", { path: "a.js", content: "x\nz\n" }, env);
  await runTool("delete_file", { path: "b/c.css" }, env);
  const diff = await runTool("view_diff", {}, env);
  assert.match(diff, /a\.js/);
  assert.match(diff, /^-y$/m);
  assert.match(diff, /^\+z$/m);
  assert.match(diff, /b\/c\.css.*deleted/);
});

test("a pattern is searched by the page, which can stop it, or refused", async () => {
  const env = makeEnv({ "a.js": "x1" });
  const search = (args) => runTool("search_files", args, env);
  const evil = "(a+)+$";
  assert.match(
    await search({ query: evil, regex: true }),
    /^Error: .*not available here/,
  );
  assert.match(await search({ query: "x", regex: false }), /a\.js:1:1: x1/);
  const asked = [];
  env.searchRegex = async (...args) => {
    asked.push(args);
    return { hits: [{ path: "a.js", line: 1, column: 2, text: "x1" }] };
  };
  assert.equal(
    await search({ query: "\\d", regex: true, glob: "*.js" }),
    "a.js:1:2: x1",
  );
  assert.deepEqual(asked, [[env.files, "\\d", { include: "*.js" }]]);
  env.searchRegex = async () => ({ hits: [], error: "That takes too long." });
  assert.equal(
    await search({ query: evil, regex: true }),
    "Error: That takes too long.",
  );
});

test("a path filter of any length or shape is answered quickly", async () => {
  const files = { [`${"a".repeat(250)}/b`]: "x" };
  const started = performance.now();
  const glob = `${"*a".repeat(90)}c`;
  assert.match(
    await runTool("list_files", { glob }, makeEnv(files)),
    /No file/,
  );
  assert.match(
    await runTool("search_files", { query: "x", glob }, makeEnv(files)),
    /No match/,
  );
  assert.match(
    await runTool("list_files", { glob: "*a".repeat(500) }, makeEnv(files)),
    /^Error: .*"glob" must be at most 200 characters/,
  );
  assert.ok(performance.now() - started < 500);
});

test("a write cannot make a file and a folder, or two spellings, of one name", async () => {
  const files = { "src/App.js": "1", "README.md": "2" };
  const env = makeEnv(files);
  for (const [name, args, reason] of [
    ["write_file", { path: "src", content: "" }, /src is a folder/],
    [
      "write_file",
      { path: "README.md/x", content: "" },
      /README\.md is a file/,
    ],
    ["write_file", { path: "src/app.js", content: "" }, /capital letters/],
    ["rename_file", { from: "README.md", to: "src" }, /src is a folder/],
    ["rename_file", { from: "README.md", to: "src/app.js" }, /capital letters/],
    ["rename_file", { from: "README.md", to: "src/App.js" }, /already exists/],
  ]) {
    const result = await runTool(name, args, env);
    assert.match(result, /^Error: /, JSON.stringify(args));
    assert.match(result, reason);
    assert.match(previewTool(name, args, files).error, reason);
  }
  assert.equal(env.files, files);
  // Another spelling of its own name, and its own folder, are free.
  await runTool("rename_file", { from: "README.md", to: "readme.md" }, env);
  await runTool("write_file", { path: "src/App.js", content: "3" }, env);
  await runTool("rename_file", { from: "src/App.js", to: "src" }, env);
  assert.deepEqual({ ...env.files }, { "readme.md": "2", src: "3" });
});

test("writes go through setFiles, or are refused", async () => {
  const env = makeEnv({ "a.js": "1" });
  const before = env.files;
  await runTool("write_file", { path: "b.js", content: "2" }, env);
  await runTool("rename_file", { from: "a.js", to: "c.js" }, env);
  await runTool(
    "edit_file",
    { path: "c.js", edits: [{ old_text: "1", new_text: "3" }] },
    env,
  );
  assert.deepEqual({ ...env.files }, { "b.js": "2", "c.js": "3" });
  assert.deepEqual(before, { "a.js": "1" });
  assert.deepEqual(env.infos[1], {
    tool: "rename_file",
    paths: ["a.js", "c.js"],
  });
  env.writesAllowed = false;
  for (const [name, args] of [
    ["write_file", { path: "x", content: "" }],
    ["delete_file", { path: "b.js" }],
  ])
    assert.match(await runTool(name, args, env), /^Error: .*not allowed/);
  assert.equal(env.infos.length, 3);
});

test("runTool: injected tools, long results and failures never throw", async () => {
  const env = makeEnv(
    { "a.js": "1" },
    {
      runCode: async ({ path, code }) => `ran ${path} ${code}`,
      checkFile: async (path) => `checked ${path}`,
      askUser: async (question) => `answer to ${question}`,
    },
  );
  assert.equal(
    await runTool("run_js", { path: "a.js" }, env),
    "ran a.js undefined",
  );
  assert.equal(await runTool("run_js", { code: "2" }, env), "ran undefined 2");
  assert.equal(
    await runTool("check_file", { path: "a.js" }, env),
    "checked a.js",
  );
  assert.equal(
    await runTool("ask_user", { question: "q" }, env),
    "answer to q",
  );
  env.runCode = async () => "z".repeat(99999);
  const long = await runTool("run_js", { code: "2" }, env);
  assert.ok(long.length <= 16000);
  assert.match(long, /left out/);
  env.runCode = async () => {
    throw new Error("boom");
  };
  assert.match(await runTool("run_js", { code: "2" }, env), /^Error: .*boom/);
  delete env.runCode;
  assert.match(await runTool("run_js", { code: "2" }, env), /^Error: /);
  assert.match(await runTool("nope", {}, env), /^Error: /);
  assert.match(await runTool("write_file", {}, env), /^Error: /);
});
