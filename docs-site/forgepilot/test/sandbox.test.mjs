import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import {
  PREVIEW_SANDBOX,
  RUNNER_SANDBOX,
  buildPreview,
  buildRunner,
  describeRun,
  planRun,
  previewPolicy,
  readSandboxMessage,
  resolveLocal,
  runnerPolicy,
  sandboxWorkerBoot,
} from "../src/core/sandbox.mjs";

const dataUrl = (code) =>
  `data:text/javascript;charset=utf-8,${encodeURIComponent(code)}`;

/** Run a plan the way the frame does, in a Node worker with data: modules. */
async function execute(files, request, timeoutMs = 4000) {
  const { plan, error } = planRun(files, request);
  if (error) return { error };
  const urls = [];
  for (const code of plan)
    urls.push(
      dataUrl(code.replace(/\u0001(\d+)\u0002/g, (_, index) => urls[index])),
    );
  const source = `
    const { parentPort } = require("node:worker_threads");
    globalThis.self = globalThis;
    globalThis.postMessage = (m) => parentPort.postMessage(m);
    globalThis.addEventListener = (t, f) => process.on("unhandledRejection", (reason) => f({ reason }));
    (${sandboxWorkerBoot})(globalThis, ${JSON.stringify(urls.at(-1))});`;
  const worker = new Worker(source, { eval: true });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      worker.once("message", (value) => (clearTimeout(timer), resolve(value)));
      worker.once("error", reject);
    });
  } finally {
    await worker.terminate();
  }
}

test("previews and runs never share the workbench origin", () => {
  for (const flags of [PREVIEW_SANDBOX, RUNNER_SANDBOX]) {
    assert.match(flags, /allow-scripts/);
    assert.doesNotMatch(flags, /allow-same-origin/);
    assert.doesNotMatch(flags, /top-navigation|popups|modals/);
  }
});

test("the policy is the first thing in a preview, whatever the page says", () => {
  for (const page of [
    "<!doctype html><html><head><title>x</title></head><body>hi</body></html>",
    "<!" + "-- <head> --><script>evil()</script>",
    "<script>evil()</script>",
    "",
  ]) {
    const { html } = buildPreview({ "index.html": page }, "index.html", {
      token: "t",
    });
    const policy = html.indexOf("Content-Security-Policy");
    assert.ok(policy > 0 && policy < 100, "policy comes first");
    assert.ok(html.indexOf("evil()") === -1 || html.indexOf("evil()") > policy);
    assert.equal(html.match(/<!doctype/gi).length, 1);
  }
});

test("network stays off unless it is allowed", () => {
  assert.doesNotMatch(previewPolicy(false), /https:|wss:/);
  assert.match(previewPolicy(true), /connect-src[^;]*https: wss:/);
  assert.match(previewPolicy(true), /frame-src 'none'/);
  assert.match(runnerPolicy(), /connect-src 'none'/);
});

test("local styles, scripts, modules and images go inline", () => {
  const files = {
    "site/index.html":
      '<head><link rel="stylesheet" href="css/a.css"></head><img src="./logo.svg"><script src="plain.js"></script><script type="module" src="/site/js/main.js"></script><script src="gone.js"></script>',
    "site/css/a.css": '@import "b.css"; .x{background:url(../logo.svg)}',
    "site/css/b.css": ".b{color:red}",
    "site/logo.svg": "<svg/>",
    "site/plain.js": 'document.write("</scr" + "ipt>"); // </script> here',
    "site/js/main.js": 'import { v } from "./util.js"; console.log(v)',
    "site/js/util.js": 'import "./main.js"; export const v = 1;',
  };
  const { html, missing } = buildPreview(files, "site/index.html", {
    token: "t",
  });
  assert.match(html, /<style>\.b\{color:red\}/);
  assert.match(html, /url\("data:image\/svg/);
  assert.match(html, /<img src="data:image\/svg/);
  assert.match(html, /<\\\/script> here/);
  const map = JSON.parse(
    html.match(/<script type="importmap">(.*?)<\/script>/)[1],
  );
  assert.deepEqual(Object.keys(map.imports).sort(), [
    "forgepilot:/site/js/main.js",
    "forgepilot:/site/js/util.js",
  ]);
  assert.match(
    decodeURIComponent(map.imports["forgepilot:/site/js/main.js"]),
    /from "forgepilot:\/site\/js\/util\.js"/,
  );
  assert.deepEqual(missing, ["gone.js"]);
});

test("links resolve inside the workspace only", () => {
  const files = { "a/b.js": "", "c.js": "", "d/index.js": "" };
  assert.equal(resolveLocal(files, "a/x.html", "b.js"), "a/b.js");
  assert.equal(resolveLocal(files, "a/x.html", "../c"), "c.js");
  assert.equal(resolveLocal(files, "a/x.html", "/d"), "d/index.js");
  assert.equal(resolveLocal(files, "a/x.html", "b.js?v=1#z"), "a/b.js");
  for (const ref of [
    "../../c.js",
    "https://x.test/b.js",
    "//x.test/b.js",
    "javascript:1",
    "__proto__",
    "constructor",
    "",
  ])
    assert.equal(resolveLocal(files, "a/x.html", ref), null, ref);
});

test("only our frame with our token is heard", () => {
  const frame = {};
  const good = { forgepilot: "t", type: "console", level: "warn", text: "hi" };
  assert.deepEqual(
    readSandboxMessage({ source: frame, data: good }, frame, "t"),
    {
      type: "console",
      level: "warn",
      text: "hi",
    },
  );
  assert.equal(
    readSandboxMessage({ source: {}, data: good }, frame, "t"),
    null,
  );
  assert.equal(
    readSandboxMessage({ source: frame, data: good }, frame, "u"),
    null,
  );
  assert.equal(
    readSandboxMessage({ source: null, data: good }, null, "t"),
    null,
  );
  for (const data of [null, 1, "x", { ...good, type: "exec" }])
    assert.equal(readSandboxMessage({ source: frame, data }, frame, "t"), null);
  const long = readSandboxMessage(
    { source: frame, data: { ...good, level: "<b>", text: "x".repeat(1e5) } },
    frame,
    "t",
  );
  assert.equal(long.text.length, 4000);
  assert.equal(long.level, "log");
  const result = readSandboxMessage(
    {
      source: frame,
      data: { forgepilot: "t", type: "result", logs: "no", tests: [null] },
    },
    frame,
    "t",
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.logs, []);
  assert.equal(result.tests[0].ok, false);
});

test("a file and its imports run, with console and default export", async () => {
  const files = {
    "src/math.js": "export const add = (a, b) => a + b;",
    "data.json": '{"n": 40}',
  };
  const result = await execute(files, {
    code: 'import { add } from "./src/math.js"; import d from "./data.json"; console.log("sum", { v: add(d.n, 2) }); export default add(1, 2);',
  });
  assert.equal(result.ok, true);
  assert.equal(result.value, "3");
  assert.deepEqual(result.logs, [{ level: "log", text: 'sum {"v":42}' }]);
});

test("the test kit reports passes and failures", async () => {
  const files = {
    "a.test.js": `
      import { test } from "node:test";
      import assert from "node:assert/strict";
      let n = 0;
      beforeEach(() => { n += 1; });
      describe("group", () => {
        it("adds", () => expect(1 + 1).toBe(2));
        it("is wrong", () => expect([1, { a: 2 }]).toEqual([1, { a: 3 }]));
      });
      test("async", async () => { await Promise.resolve(); assert.equal(n, 3); });
      test("throws", () => assert.throws(() => { throw new TypeError("bad"); }, /bad/));
      test("not", () => expect("abc").not.toContain("b"));
    `,
  };
  const result = await execute(files, { path: "a.test.js" });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.tests.map((entry) => [entry.name, entry.ok]),
    [
      ["group > adds", true],
      ["group > is wrong", false],
      ["async", true],
      ["throws", true],
      ["not", false],
    ],
  );
  const text = describeRun({ ...result, value: null });
  assert.match(text, /Tests: 3 passed, 2 failed/);
  assert.match(text, /FAILED group > is wrong: .*Expected/s);
});

test("errors come back as text", async () => {
  const thrown = await execute({}, { code: 'throw new Error("boom")' });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /boom/);
  assert.match((await execute({}, { path: "nope.js" })).error, /no file/);
  const circle = { "a.js": 'import "./b.js"', "b.js": 'import "./a.js"' };
  assert.match((await execute(circle, { path: "a.js" })).error, /circle/);
  assert.match(
    (await execute({ "a.ts": "let x: number" }, { path: "a.ts" })).error,
    /compiler/,
  );
});

test("a runner page keeps hostile code inside its data", () => {
  const { plan } = planRun(
    {},
    { code: 'console.log("</script><script>parent.x=1</script>")' },
  );
  const html = buildRunner(plan, { token: "t" });
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.match(html, /Content-Security-Policy/);
});

test("a style file that imports itself does not grow without end", () => {
  const files = {
    "index.html": '<link rel="stylesheet" href="a.css">',
    "a.css": '@import "a.css"; @import "b.css"; @import "b.css"; .a{}',
    "b.css": '@import "a.css"; .b{}',
  };
  const { html } = buildPreview(files, "index.html", { token: "t" });
  assert.equal(html.split(".b{}").length - 1, 1);
});

test("odd objects from a frame cannot make the reader throw", () => {
  const frame = {};
  const odd = { toString: 1, valueOf: 1 };
  for (const type of ["console", "result"]) {
    const data = { forgepilot: "t", type, text: odd, error: odd, value: odd };
    assert.ok(readSandboxMessage({ source: frame, data }, frame, "t"));
  }
});

test("allowing the internet for some hosts allows only those", () => {
  const policy = previewPolicy(["cdn.test", "x.test; script-src *"]);
  assert.match(policy, /script-src[^;]*https:\/\/cdn\.test/);
  assert.match(policy, /connect-src[^;]*wss:\/\/cdn\.test/);
  assert.doesNotMatch(policy, /x\.test|https:( |;|$)/);
});

test("the page's own import map is merged with ours", () => {
  const files = {
    "index.html":
      '<script type="importmap">{"imports":{"three":"https://cdn.test/three.js"}}</script><script type="module">import "./a.js"</script>',
    "a.js": 'import "three";',
  };
  const { html } = buildPreview(files, "index.html", { token: "t" });
  const maps = [...html.matchAll(/<script type="importmap">(.*?)<\/script>/g)];
  assert.equal(maps.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(maps[0][1]).imports), [
    "three",
    "forgepilot:/a.js",
  ]);
});

test("large hostile pages are prepared quickly", () => {
  for (const piece of [
    "<script>",
    "<script ",
    "<link ",
    "<img ",
    "@import a ",
  ]) {
    const text = piece.repeat(200000 / piece.length);
    const started = performance.now();
    buildPreview(
      {
        "i.html": `<link rel="stylesheet" href="a.css">${text}`,
        "a.css": text,
      },
      "i.html",
      { token: "t" },
    );
    assert.ok(performance.now() - started < 2000, piece);
  }
});

test("connection hints and parser-made shadow roots are off without internet", () => {
  const files = {
    "i.html":
      '<link href="https://x.test" rel=preconnect><link rel="dns-prefetch" href="//x.test"><div><template shadowrootmode="closed"></template></div>',
  };
  const off = buildPreview(files, "i.html", { token: "t" }).html;
  assert.doesNotMatch(off, /x\.test|<template shadowrootmode/);
  const on = buildPreview(files, "i.html", { token: "t", allowNetwork: true });
  assert.match(on.html, /rel=preconnect/);
});
