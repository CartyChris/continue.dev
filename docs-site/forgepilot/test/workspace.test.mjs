import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  buildTree,
  globMatcher,
  hasFile,
  normalizePath,
  pathClash,
  readFile,
  renameFile,
  replaceAll,
  searchFiles,
  searchWorkerSource,
  withFile,
  withoutFile,
} from "../src/core/workspace.mjs";

test("normalizePath cleans usable paths", () => {
  for (const [input, expected] of [
    [" src/a.js ", "src/a.js"],
    ["src\\ui\\a.js", "src/ui/a.js"],
    ["./a.js", "a.js"],
    ["/a.js", "a.js"],
    ["././/a//./b.js", "a/b.js"],
    ["a/../b.js", "b.js"],
    [".env", ".env"],
    ["..a/b..js", "..a/b..js"],
    ["x".repeat(260), "x".repeat(260)],
  ])
    assert.equal(normalizePath(input), expected, JSON.stringify(input));
});

test("normalizePath rejects unusable paths", () => {
  for (const input of [
    "",
    "  ",
    ".",
    "/",
    "src/",
    "src\\",
    "src/.",
    "src/..",
    "../x",
    "../../x",
    "a/../../x",
    "..\\x",
    "a\nb",
    "a\u0000b",
    "a\u202egnp.js",
    "x".repeat(261),
    "__proto__",
    "a/__proto__/b",
    "constructor",
    "prototype",
    "toString",
    null,
    undefined,
    3,
    {},
  ])
    assert.equal(normalizePath(input), null, String(input).slice(0, 20));
});

test("file helpers are pure and safe with hostile names", () => {
  const files = Object.freeze({ "a.js": "1" });
  const added = withFile(files, "./b.js", "2");
  assert.deepEqual({ ...added }, { "a.js": "1", "b.js": "2" });
  assert.deepEqual(files, { "a.js": "1" });
  assert.deepEqual({ ...withoutFile(added, "a.js") }, { "b.js": "2" });
  assert.deepEqual(
    { ...renameFile(added, "a.js", "c/d.js") },
    { "b.js": "2", "c/d.js": "1" },
  );
  assert.equal(hasFile(files, "a.js"), true);
  assert.equal(hasFile(files, "constructor"), false);
  assert.equal(hasFile(files, "__proto__"), false);
  assert.equal(readFile(files, "/a.js"), "1");
  assert.equal(readFile(files, "toString"), null);
  assert.throws(() => withFile(files, "__proto__", "x"), /Invalid/);
  assert.throws(() => withFile(files, "../x", "x"), /Invalid/);
  assert.throws(() => renameFile(files, "no.js", "x.js"), /No such file/);
  assert.throws(() => renameFile(added, "a.js", "b.js"), /exists/);
  const inherited = Object.create({ "ghost.js": "x" });
  assert.deepEqual(Object.keys(withFile(inherited, "a", "1")), ["a"]);
});

test("buildTree nests, puts folders first and sorts naturally", () => {
  const tree = buildTree(["f10.js", "f2.js", "z/b.js", "z/a/c.js", "../bad"]);
  const show = (node) =>
    node.type === "dir" ? { [node.path]: node.children.map(show) } : node.path;
  assert.deepEqual(show(tree), {
    "": [{ z: [{ "z/a": ["z/a/c.js"] }, "z/b.js"] }, "f2.js", "f10.js"],
  });
  assert.equal(tree.children[0].children[0].name, "a");
});

test("globMatcher", () => {
  for (const [glob, yes, no] of [
    ["*.js", ["a.js"], ["a/b.js", "ajs"]],
    ["**/*.js", ["a.js", "a/b/c.js"], ["a.ts"]],
    ["src/**", ["src/a", "src/a/b"], ["srcx/a"]],
    ["a?.js", ["ab.js"], ["a/.js", "a.js"]],
    ["*.{js,t?}", ["a.js", "a.ts"], ["a.css"]],
    ["a{b", ["a{b"], ["ab"]],
    ["a(b)+[c].$", ["a(b)+[c].$"], ["ab"]],
    ["a}b{c}", ["a}b{c}"], ["abc"]],
    ["a,b", ["a,b"], ["a", "b"]],
    ["{a,{b,c}d}.js", ["a.js", "bd.js", "cd.js"], ["b.js", "ad.js"]],
    ["{src/**/,}*.js", ["a.js", "src/a.js", "src/x/a.js"], ["lib/a.js"]],
    ["a**b", ["ab", "a/x/b"], ["a/x/bc"]],
    ["**/a/**", ["a/b", "x/a/b"], ["xa/b", "a"]],
    ["?.js", ["\u{1f600}.js"], ["ab.js"]],
    ["*", ["a"], ["a/b"]],
  ]) {
    for (const p of yes) assert.ok(globMatcher(glob)(p), `${glob} ${p}`);
    for (const p of no) assert.ok(!globMatcher(glob)(p), `${glob} ${p}`);
  }
});

test("no glob can take long", () => {
  const path = `${"a".repeat(250)}/b`;
  const started = performance.now();
  for (const glob of [
    `${"*a".repeat(90)}c`,
    `${"**/".repeat(60)}c`,
    `${"{a,a}".repeat(39)}c`,
    `${"{*,**}".repeat(33)}c`,
  ])
    assert.equal(globMatcher(glob)(path), false, glob.slice(0, 10));
  assert.ok(performance.now() - started < 500);
});

test("pathClash says why a new name cannot stand beside the others", () => {
  const files = { "src/App.js": "1", "README.md": "2" };
  for (const free of ["src/b.js", "src.js", "README.md.txt", "a/README.md"])
    assert.equal(pathClash(files, free), null, free);
  for (const [path, reason] of [
    ["src/App.js", /^src\/App\.js already exists\.$/],
    ["./src//App.js", /^src\/App\.js already exists\.$/],
    ["src/app.js", /src\/App\.js already exists.*capital letters/],
    ["readme.MD", /README\.md already exists.*capital letters/],
    ["src", /^src is a folder\.$/],
    ["SRC", /^SRC is a folder\.$/],
    ["README.md/a.js", /^README\.md is a file/],
    ["readme.md/a.js", /^README\.md is a file/],
    ["../a.js", /cannot be used/],
    ["__proto__", /cannot be used/],
  ])
    assert.match(pathClash(files, path) ?? "", reason, path);
});

test("the search worker's code stands on its own", () => {
  const sent = [];
  const world = vm.createContext({ postMessage: (data) => sent.push(data) });
  vm.runInContext(searchWorkerSource(), world);
  const ask = (...data) => {
    world.onmessage({ data });
    return JSON.parse(JSON.stringify(sent.at(-1)));
  };
  const options = { regex: true, include: "**/*.{css,js}" };
  assert.deepEqual(
    ask("searchFiles", project, "t.o", options),
    searchFiles(project, "t.o", options),
  );
  assert.equal(
    ask("replaceAll", project, "(x)\\.y", "$1", options).files["b/c.css"],
    "x two",
  );
  assert.match(ask("searchFiles", project, "(", options).error, /Invalid/);
});

const project = {
  "a.js": "one Two\r\ntwo two\n",
  "b/c.css": "x.y two",
};

test("searchFiles finds text with line and column", () => {
  const { hits, truncated, error } = searchFiles(project, "two");
  assert.deepEqual(
    hits.map((h) => `${h.path}:${h.line}:${h.column}:${h.text}`),
    [
      "a.js:1:5:one Two",
      "a.js:2:1:two two",
      "a.js:2:5:two two",
      "b/c.css:1:5:x.y two",
    ],
  );
  assert.equal(truncated, false);
  assert.ok(!error);
  const count = (query, opts) => searchFiles(project, query, opts).hits.length;
  assert.equal(count("two", { caseSensitive: true }), 3);
  assert.equal(count("two", { include: "**/*.css" }), 1);
  assert.equal(count("x.y"), 1);
  assert.equal(count("t.o"), 0);
  assert.equal(count("t.o", { regex: true }), 4);
  assert.equal(count("^", { regex: true }), 4);
});

test("searchFiles limits, bad patterns and the time budget", () => {
  const limited = searchFiles(project, "two", { limit: 2 });
  assert.equal(limited.hits.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal(searchFiles(project, "two", { limit: 4 }).truncated, false);
  assert.match(searchFiles(project, "(", { regex: true }).error, /Invalid/);
  assert.ok(searchFiles(project, "").error);
  let clock = 0;
  const slow = searchFiles({ a: "x\n".repeat(50) }, "x", {
    regex: true,
    budgetMs: 10,
    now: () => clock++,
  });
  assert.equal(slow.truncated, true);
  assert.ok(slow.hits.length < 12);
  const long = { a: "x".repeat(3000) + "needle" };
  assert.equal(searchFiles(long, "needle", { regex: true }).hits.length, 0);
  const [hit] = searchFiles(long, "needle").hits;
  assert.equal(hit.column, 3001);
  assert.equal(hit.text, "needle");
});

test("replaceAll replaces literally and reports counts", () => {
  const { files, changed } = replaceAll(project, "two", "$&$1");
  assert.equal(files["a.js"], "one $&$1\r\n$&$1 $&$1\n");
  assert.deepEqual(changed, [
    { path: "a.js", count: 3 },
    { path: "b/c.css", count: 1 },
  ]);
  assert.equal(project["b/c.css"], "x.y two");
  const swapped = replaceAll(project, "(x)\\.(y)", "$2.$1", { regex: true });
  assert.equal(swapped.files["b/c.css"], "y.x two");
  const bad = replaceAll(project, "(", "", { regex: true });
  assert.match(bad.error, /Invalid/);
  assert.equal(bad.files, project);
});
