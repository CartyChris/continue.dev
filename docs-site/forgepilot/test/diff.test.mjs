import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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

import {
  applyHunks,
  diffHunks,
  diffLines,
  diffStat,
  similarity,
  unifiedPatch,
} from "../src/core/diff.mjs";

function prng(seed) {
  let s = seed;
  return (n) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * n);
  };
}

function randomPair(rand) {
  const eol = rand(4) ? "\n" : "\r\n";
  const line = () => "abcdef"[rand(6)].repeat(rand(3));
  const a = Array.from({ length: rand(30) }, line);
  const b = [...a];
  for (let n = rand(8); n > 0; n--)
    b.splice(
      rand(b.length + 1),
      rand(3),
      ...Array.from({ length: rand(3) }, line),
    );
  const end = () => (rand(2) ? eol : "");
  return [a.join(eol) + end(), b.join(eol) + end()];
}

const brief = (a, b) =>
  diffLines(a, b).map(
    (l) => ({ same: " ", add: "+", del: "-" })[l.type] + l.text,
  );

test("diffLines reports types and line numbers", () => {
  assert.deepEqual(diffLines("a\nb\nc\n", "a\nx\nc\n"), [
    { type: "same", text: "a", oldLine: 1, newLine: 1 },
    { type: "del", text: "b", oldLine: 2, newLine: null },
    { type: "add", text: "x", oldLine: null, newLine: 2 },
    { type: "same", text: "c", oldLine: 3, newLine: 3 },
  ]);
});

test("empty strings, CRLF and missing final newline", () => {
  assert.deepEqual(diffLines("", ""), []);
  assert.deepEqual(brief("", "a\n"), ["+a"]);
  assert.deepEqual(brief("a", ""), ["-a"]);
  assert.deepEqual(brief("a\r\nb\r\n", "a\r\nb\n"), [" a\r", "-b\r", "+b"]);
  assert.deepEqual(brief("a\nb", "a\nb\n"), [" a", "-b", "+b"]);
  assert.deepEqual(brief("\n", "\n\n"), [" ", "+"]);
  assert.deepEqual(brief("__proto__\n", "constructor\n"), [
    "-__proto__",
    "+constructor",
  ]);
});

test("diff is minimal on a known case", () => {
  const split = (s) => [...s].join("\n") + "\n";
  assert.deepEqual(diffStat(split("abcabba"), split("cbabac")), {
    added: 2,
    removed: 3,
  });
  assert.deepEqual(diffStat("a\n", "a\n"), { added: 0, removed: 0 });
});

test("hunks merge when close and split when far", () => {
  const a = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);
  const b = [...a];
  b[4] = "x";
  b[10] = "y";
  b.splice(25, 1);
  const text = (l) => l.join("\n") + "\n";
  const hunks = diffHunks(text(a), text(b));
  assert.deepEqual(
    hunks.map((h) => [h.id, h.oldStart, h.oldLines, h.newStart, h.newLines]),
    [
      [0, 2, 13, 2, 13],
      [1, 23, 7, 23, 6],
    ],
  );
  assert.equal(diffHunks(text(a), text(b), 0).length, 3);
  assert.equal(hunks[0].lines[0].text, "l2");
  assert.deepEqual(diffHunks("a", "a"), []);
  const [created] = diffHunks("", "a\nb\n");
  assert.deepEqual([created.oldStart, created.oldLines], [0, 0]);
});

test("applyHunks applies only accepted hunks", () => {
  const a = Array.from({ length: 30 }, (_, i) => `l${i}\n`);
  const b = [...a];
  b[2] = "x\n";
  b[25] = "y\n";
  const onlySecond = [...a];
  onlySecond[25] = "y\n";
  assert.equal(applyHunks(a.join(""), b.join(""), [1]), onlySecond.join(""));
});

test("property: 300 random edits", () => {
  const rand = prng(42);
  for (let i = 0; i < 300; i++) {
    const [a, b] = randomPair(rand);
    const note = JSON.stringify([a, b]);
    const lines = diffLines(a, b);
    const side = (skip) =>
      lines.filter((l) => l.type !== skip).map((l) => l.text);
    const plain = (s) => (s === "" ? [] : s.replace(/\n$/, "").split("\n"));
    assert.deepEqual(side("add"), plain(a), note);
    assert.deepEqual(side("del"), plain(b), note);
    for (const context of [0, 1, 3]) {
      const ids = diffHunks(a, b, context).map((h) => h.id);
      assert.equal(applyHunks(a, b, ids, context), b, note);
      assert.equal(applyHunks(a, b, [], context), a, note);
      const some = ids.filter(() => rand(2));
      const mixed = applyHunks(a, b, some, context);
      const rest = diffHunks(mixed, b, context);
      assert.equal(
        applyHunks(mixed, b, new Set(rest.map((h) => h.id)), context),
        b,
        note,
      );
      if (some.length === 0) assert.equal(mixed, a, note);
    }
  }
});

test("large files are fast, unrelated files fall back to replace", () => {
  const a = Array.from({ length: 10_000 }, (_, i) => `line ${i % 700} ${i}\n`);
  const b = [...a];
  for (let i = 0; i < 50; i++) b[i * 199 + 7] = `changed ${i}\n`;
  const [ta, tb] = [a.join(""), b.join("")];
  diffLines(ta, tb);
  let start = performance.now();
  assert.deepEqual(diffStat(ta, tb), { added: 50, removed: 50 });
  assert.ok(performance.now() - start < 200);

  const rand = prng(7);
  const noise = () =>
    Array.from({ length: 20_000 }, () => `${rand(500)}\n`).join("");
  const [x, y] = [`top\n${noise()}end\n`, `top\n${noise()}end\n`];
  start = performance.now();
  const lines = diffLines(x, y);
  assert.ok(performance.now() - start < 2000);
  assert.equal(lines[0].type, "same");
  assert.equal(lines.at(-1).type, "same");
  assert.equal(applyHunks(x, y, [0]), y);
});

test("unifiedPatch text", () => {
  const patch = unifiedPatch("src/a.js", "a\nb", "a\nc\n");
  assert.ok(
    patch.endsWith(
      "--- a/src/a.js\n+++ b/src/a.js\n@@ -1,2 +1,2 @@\n a\n-b\n" +
        "\\ No newline at end of file\n+c\n",
    ),
    patch,
  );
  assert.match(
    unifiedPatch("n", null, "x\n"),
    /--- \/dev\/null\n\+\+\+ b\/n\n@@ -0,0 \+1 @@\n\+x\n$/,
  );
  assert.match(
    unifiedPatch("n", "x\n", null),
    /--- a\/n\n\+\+\+ \/dev\/null\n/,
  );
  assert.equal(unifiedPatch("n", "x", "x"), "");
  const hostile = unifiedPatch("a\n+++ b/evil", "x\n", "y\n");
  assert.doesNotMatch(hostile, /^\+\+\+ b\/evil/m);
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

test("git apply accepts the patches", { skip: !hasGit }, () => {
  const rand = prng(99);
  const cases = [
    ["dir/new.txt", null, "a\nb"],
    ["empty.txt", null, ""],
    ["gone.txt", "a\nb", null],
    ["gone-empty.txt", "", null],
    ["with space.txt", "a\n", "b\n"],
    ['q"\\\té\n.txt', "a\n", "b\n"],
    ["fill.txt", "", "a\n"],
  ];
  for (let i = 0; i < 40; i++) cases.push([`r${i}.txt`, ...randomPair(rand)]);
  const dir = mkdtempSync(join(tmpdir(), "forgepilot-diff-"));
  try {
    for (const [path, a] of cases) {
      if (a === null) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), a);
    }
    const input = cases.map(([p, a, b]) => unifiedPatch(p, a, b)).join("");
    const run = spawnSync("git", ["apply", "--whitespace=nowarn", "-"], {
      cwd: dir,
      input,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() },
    });
    assert.equal(run.status, 0, String(run.stderr));
    for (const [path, , b] of cases) {
      if (b === null) assert.ok(!existsSync(join(dir, path)), path);
      else assert.equal(readFileSync(join(dir, path), "utf8"), b, path);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("similarity", () => {
  assert.equal(similarity("", ""), 1);
  assert.equal(similarity("a\nb\n", "a\nb\n"), 1);
  assert.equal(similarity("a\n", "b\n"), 0);
  assert.equal(similarity("a\nb\n", "a\nc\n"), 0.5);
  assert.equal(similarity("a\na\na\n", "a\n"), 0.5);
});
