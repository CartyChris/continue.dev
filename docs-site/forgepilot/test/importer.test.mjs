import test from "node:test";
import assert from "node:assert/strict";
import {
  fetchPublicRepo,
  parseRepoUrl,
  planImport,
} from "../src/core/importer.mjs";

const item = (path, text = "x") => ({ path, text, size: text?.length ?? 9 });
const reasons = (plan) =>
  Object.fromEntries(plan.skipped.map((s) => [s.path, s.reason]));

test("strips one common top folder and reports conflicts", () => {
  const plan = planImport([item("repo/src/a.js", "1"), item("repo/README")], {
    existing: { "src/a.js": "old", other: "" },
  });
  assert.deepEqual(plan.files, { "src/a.js": "1", README: "x" });
  assert.deepEqual(plan.conflicts, ["src/a.js"]);
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(planImport([item("a/x"), item("b/y")]).files, {
    "a/x": "x",
    "b/y": "x",
  });
  assert.deepEqual(planImport([item("r/a/x"), item("r/a/y")]).files, {
    "a/x": "x",
    "a/y": "x",
  });
  assert.deepEqual(planImport([item("a"), item("a/b")]).files, {
    a: "x",
    "a/b": "x",
  });
});

test("skips generated folders, secrets, binaries and big lock files", () => {
  const lock = "x".repeat(200_001);
  const bad = [
    item("r/node_modules/p/i.js"),
    item("r/pkg/node_modules/p/i.js"),
    item("r/.git/config"),
    item("r/dist/a.js"),
    item("r/build/a.js"),
    item("r/.next/a.js"),
    item("r/.env"),
    item("r/sub/.env.local"),
    item("r/.ENV"),
    item("r/cert.pem"),
    item("r/server.key"),
    item("r/id_rsa"),
    item("r/id_rsa.pub"),
    item("r/logo.png", null),
    item("r/package-lock.json", lock),
    item("r/yarn.lock", lock),
  ];
  const good = [
    item("r/.env.example"),
    item("r/a/yarn.lock"),
    item("r/builder.js"),
    item("r/keyboard.js"),
  ];
  const plan = planImport([...bad, ...good]);
  assert.deepEqual(
    Object.keys(plan.files),
    good.map((g) => g.path.slice(2)),
  );
  assert.equal(plan.skipped.length, bad.length);
  for (const s of plan.skipped) assert.ok(s.reason.length > 5);
  assert.match(reasons(plan)[".env"], /secret/i);
  assert.match(reasons(plan)["logo.png"], /binary/i);
});

test("a folder that is always skipped is not stripped into the project", () => {
  for (const top of ["node_modules", ".git", "dist"])
    assert.deepEqual(planImport([item(`${top}/a.js`)]).files, {});
});

test("unsafe paths never land, and neither do names that shadow object keys", () => {
  const plan = planImport(
    [
      item("../../etc/passwd"),
      item("__proto__"),
      item("a/__proto__/b"),
      item(""),
      item("toString"),
      item("ok"),
    ],
    { existing: {} },
  );
  assert.deepEqual(Object.keys(plan.files), ["ok"]);
  assert.deepEqual(plan.conflicts, []);
  assert.equal(plan.skipped.length, 5);
  assert.equal({}.b, undefined);
});

test("size limits use the real size; duplicates keep the first", () => {
  const liar = { path: "big", text: "é".repeat(600), size: 1 };
  assert.match(
    planImport([liar, item("a")], { maxFile: 1000 }).skipped[0].reason,
    /large/i,
  );
  const plan = planImport(
    [item("a", "x".repeat(60)), item("b", "x".repeat(60)), item("c")],
    { maxTotal: 100 },
  );
  assert.deepEqual(Object.keys(plan.files), ["a", "c"]);
  assert.match(plan.skipped[0].reason, /total/i);
  const dup = planImport([item("a", "1"), item("./a", "2"), item("b")]);
  assert.deepEqual(dup.files, { a: "1", b: "x" });
  assert.match(dup.skipped[0].reason, /twice/i);
});

test("parseRepoUrl", () => {
  const base = { owner: "o-1", repo: "re.po_x", ref: null, dir: "" };
  for (const ok of [
    "o-1/re.po_x",
    " https://github.com/o-1/re.po_x ",
    "https://github.com/o-1/re.po_x/",
    "https://github.com/o-1/re.po_x.git",
    "o-1/re.po_x.git",
  ])
    assert.deepEqual(parseRepoUrl(ok), base, ok);
  assert.deepEqual(
    parseRepoUrl("https://github.com/o/r/tree/v1.2/docs/my%20site/"),
    { owner: "o", repo: "r", ref: "v1.2", dir: "docs/my site" },
  );
  assert.equal(parseRepoUrl("https://github.com/o/r/tree/main").dir, "");
  for (const bad of [
    "",
    null,
    42,
    "o",
    "o/r/x",
    "o/..",
    "o/.git",
    "-o/r",
    "o/r x",
    "https://gitlab.com/o/r",
    "https://github.com.evil.com/o/r",
    "https://github.com@evil.com/o/r",
    "https://evil.com/https://github.com/o/r",
    "http://github.com/o/r",
    "javascript:alert(1)",
    "https://github.com/o/r/blob/main/a.js",
    "https://github.com/o/r/tree/main/../../x",
    "https://github.com/o/r/tree/main/%2e%2e/x",
    "https://github.com/o/r/tree/main/%zz",
    "https://github.com/o/r/tree/..",
  ])
    assert.equal(parseRepoUrl(bad), null, String(bad));
});

const API = "https://api.github.com/repos/o/r";
const RAW = "https://raw.githubusercontent.com/o/r/";
const blob = (path, size = 5) => ({ path, type: "blob", mode: "100644", size });
const status = (code) => Object.assign(new Error("http"), { status: code });
const github = (tree, extra = {}) => {
  const calls = [];
  return {
    calls,
    fetchJson: async (url) => {
      calls.push(url);
      return url === API ? { default_branch: "main" } : { tree, ...extra };
    },
    fetchText: async (url) => {
      calls.push(url);
      return `text of ${url.slice(RAW.length)}`;
    },
  };
};
const spec = { owner: "o", repo: "r", ref: null, dir: "" };

test("fetchPublicRepo looks up the branch, filters and encodes", async () => {
  const net = github([
    blob("a b/#1?.js"),
    blob("node_modules/x.js"),
    blob(".env"),
    blob("logo.png"),
    blob("huge.txt", 2e6),
    blob("../evil"),
    { path: "a b", type: "tree", mode: "040000" },
    { path: "link", type: "blob", mode: "120000", size: 3 },
    { path: "sub", type: "commit", mode: "160000" },
  ]);
  const seen = [];
  const out = await fetchPublicRepo(spec, {
    ...net,
    onProgress: (p) => seen.push(p),
  });
  assert.deepEqual(net.calls, [
    API,
    `${API}/git/trees/main?recursive=1`,
    `${RAW}main/a%20b/%231%3F.js`,
  ]);
  assert.equal(out.ref, "main");
  assert.deepEqual(
    out.items.map((i) => i.path),
    ["a b/#1?.js"],
  );
  assert.equal(out.items[0].text, "text of main/a%20b/%231%3F.js");
  assert.equal(out.skipped.length, 6);
  assert.deepEqual(seen.at(-1), { done: 1, total: 1 });
});

test("a ref and folder are honoured without a branch lookup", async () => {
  const net = github([blob("docs/a.md"), blob("docs2/b.md"), blob("c.md")]);
  const out = await fetchPublicRepo({ ...spec, ref: "v1", dir: "docs" }, net);
  assert.deepEqual(
    out.items.map((i) => i.path),
    ["a.md"],
  );
  assert.deepEqual(net.calls, [
    `${API}/git/trees/v1?recursive=1`,
    `${RAW}v1/docs/a.md`,
  ]);
  await assert.rejects(
    fetchPublicRepo({ ...spec, dir: "nope" }, github([blob("a")])),
    /nope/,
  );
});

test("six downloads at a time, in tree order, up to the limit", async () => {
  const net = github(Array.from({ length: 30 }, (_, i) => blob(`f${i}.js`)));
  let live = 0;
  let peak = 0;
  net.fetchText = async (url) => {
    peak = Math.max(peak, ++live);
    await new Promise((r) => setTimeout(r, Math.random() * 4));
    live--;
    return url.endsWith("f1.js") ? "bin\0" : "t";
  };
  const out = await fetchPublicRepo(spec, { ...net, limit: 20 });
  assert.equal(peak, 6);
  assert.deepEqual(
    out.items.map((i) => i.path),
    Array.from({ length: 20 }, (_, i) => `f${i}.js`),
  );
  assert.equal(out.items[1].text, null);
  assert.equal(out.skipped.length, 10);
  assert.match(out.skipped[0].reason, /20/);
});

test("plain messages for GitHub failures", async () => {
  const failing = (code) => ({
    ...github([]),
    fetchJson: async () => {
      throw status(code);
    },
  });
  await assert.rejects(
    fetchPublicRepo(spec, failing(404)),
    /not found.*private/i,
  );
  await assert.rejects(fetchPublicRepo(spec, failing(403)), /limit/i);
  await assert.rejects(fetchPublicRepo(spec, failing(429)), /limit/i);
  await assert.rejects(fetchPublicRepo(spec, failing(500)), /500/);
  await assert.rejects(
    fetchPublicRepo(spec, github([blob("a")], { truncated: true })),
    /too big/i,
  );
  await assert.rejects(
    fetchPublicRepo(spec, { ...github([]), fetchJson: async () => null }),
    /unexpected/i,
  );
});

test("one missing file is skipped; a rate limit stops the rest", async () => {
  const net = github(Array.from({ length: 40 }, (_, i) => blob(`f${i}.js`)));
  const fetchText = async (url) => {
    if (url.endsWith("f3.js")) throw status(404);
    return "t";
  };
  const out = await fetchPublicRepo(spec, { ...net, fetchText });
  assert.equal(out.items.length, 39);
  assert.equal(out.skipped[0].path, "f3.js");
  let calls = 0;
  await assert.rejects(
    fetchPublicRepo(spec, {
      ...net,
      fetchText: async () => {
        calls++;
        throw status(403);
      },
    }),
    /limit/i,
  );
  assert.ok(calls <= 6);
  await assert.rejects(
    fetchPublicRepo(spec, {
      ...net,
      fetchText: async () => {
        throw new Error("offline");
      },
    }),
    /none of the files/i,
  );
});
