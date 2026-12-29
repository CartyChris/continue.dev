import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeText,
  isProbablyText,
  unzipFiles,
  zipFiles,
} from "../src/core/zip.mjs";

const now = new Date("2026-01-02T03:04:06Z");
const enc = (s) => new TextEncoder().encode(s);
const have = (cmd, arg) => spawnSync(cmd, [arg]).status === 0;
const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fp-zip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const sample = [
  { path: "a.txt", data: "hello ".repeat(500) },
  { path: "src/naïve 📦.js", data: "let x = 1;\n" },
  { path: "bin.dat", data: Uint8Array.from({ length: 300 }, (_, i) => i) },
  { path: "empty", data: "" },
];
const sampleBytes = (e) => (typeof e.data === "string" ? enc(e.data) : e.data);
const find = (bytes, sig) => {
  for (let i = bytes.length - 4; i >= 0; i--)
    if (new DataView(bytes.buffer, bytes.byteOffset).getUint32(i, true) === sig)
      return i;
  return -1;
};
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const patched = (bytes, fn) => {
  const copy = bytes.slice();
  fn(new DataView(copy.buffer), copy);
  return copy;
};
const python = (t, script, ...args) => {
  const dir = temp(t);
  const file = join(dir, "script.py");
  writeFileSync(file, script);
  return execFileSync("python3", ["-I", file, ...args]);
};

test("round-trips text, unicode names, binary and empty files", async () => {
  const out = await unzipFiles(await zipFiles(sample, { now }));
  assert.deepEqual(
    out.map((e) => e.path),
    sample.map((e) => e.path),
  );
  out.forEach((e, i) => assert.deepEqual(e.data, sampleBytes(sample[i])));
});

test("same input and time give the same bytes", async () => {
  const a = await zipFiles(sample, { now });
  assert.deepEqual(a, await zipFiles(sample, { now }));
  assert.deepEqual(a, await zipFiles(sample, { now: now.getTime() }));
});

test("an empty archive round-trips", async () => {
  assert.deepEqual(await unzipFiles(await zipFiles([], { now })), []);
});

test("deflates only when smaller, and stores without a compressor", async () => {
  const big = [{ path: "a", data: "x".repeat(5000) }];
  const small = await zipFiles(big, { now });
  const stored = await zipFiles(big, { now, deflate: null });
  assert.ok(small.length < 500);
  assert.ok(stored.length > 5000);
  const worse = await zipFiles(big, {
    now,
    deflate: async (d) => new Uint8Array(d.length + 1),
  });
  assert.deepEqual(worse, stored);
  assert.deepEqual(await unzipFiles(stored), await unzipFiles(small));
});

test("directories and __MACOSX are skipped", async () => {
  const bytes = await zipFiles(
    [
      { path: "dir/", data: "" },
      { path: "__MACOSX/._a", data: "x" },
      { path: "a", data: "y" },
    ],
    { now },
  );
  assert.deepEqual(
    (await unzipFiles(bytes)).map((e) => e.path),
    ["a"],
  );
});

test("limits are enforced on real output, not on declared sizes", async () => {
  const bomb = await zipFiles([{ path: "z", data: new Uint8Array(3e6) }], {
    now,
  });
  await assert.rejects(unzipFiles(bomb, { maxEntry: 1e6 }), /too large/i);
  await assert.rejects(unzipFiles(bomb, { maxTotal: 1e6 }), /too large/i);
  const lying = patched(bomb, (v) =>
    v.setUint32(find(bomb, CENTRAL) + 24, 10, true),
  );
  await assert.rejects(
    unzipFiles(lying, { maxEntry: 1e6 }),
    /too large|damaged/i,
  );
  const many = await zipFiles(
    ["a", "b", "c"].map((path) => ({ path, data: "" })),
    { now },
  );
  await assert.rejects(unzipFiles(many, { maxEntries: 2 }), /too many/i);
  const total = await zipFiles(
    ["a", "b", "c"].map((path) => ({ path, data: "x".repeat(400) })),
    { now },
  );
  await assert.rejects(unzipFiles(total, { maxTotal: 1000 }), /too large/i);
});

test("encrypted, ZIP64, unknown methods and damage are named", async () => {
  const good = await zipFiles([{ path: "a.txt", data: "hi".repeat(99) }], {
    now,
  });
  const c = find(good, CENTRAL);
  const e = find(good, END);
  const cases = [
    [(v) => v.setUint16(c + 8, 0x801, true), /password|encrypted/i],
    [(v) => v.setUint16(e + 10, 0xffff, true), /ZIP64/i],
    [(v) => v.setUint32(c + 42, 0xffffffff, true), /ZIP64/i],
    [(v) => v.setUint16(c + 10, 12, true), /method/i],
    [(v) => v.setUint32(c + 16, 1, true), /damaged/i],
    [(v) => v.setUint32(c + 20, 9e8, true), /damaged/i],
    [(v) => v.setUint32(c + 20, 3, true), /damaged/i],
    [(v) => v.setUint32(e + 16, 7, true), /damaged/i],
    [(v) => v.setUint32(0, 0, true), /damaged/i],
    [(v, b) => b.fill(0xff, 36, 40), /damaged/i],
  ];
  for (const [change, message] of cases)
    await assert.rejects(unzipFiles(patched(good, change)), message);
  for (let n = 0; n < good.length; n += 7)
    await assert.rejects(unzipFiles(good.slice(0, n)), /zip/i);
  await assert.rejects(unzipFiles(enc("not a zip")), /zip/i);
});

test("works on a view into a larger buffer", async () => {
  const good = await zipFiles(sample, { now });
  const big = new Uint8Array(good.length + 20);
  big.set(good, 10);
  const out = await unzipFiles(big.subarray(10, 10 + good.length));
  assert.equal(out.length, sample.length);
});

test("text detection", () => {
  assert.equal(isProbablyText(enc("héllo\n")), true);
  assert.equal(isProbablyText(new Uint8Array()), true);
  assert.equal(isProbablyText(new Uint8Array([65, 0, 66])), false);
  assert.equal(isProbablyText(new Uint8Array([0xff, 0xfe, 0x41])), false);
  assert.equal(isProbablyText(enc("é".repeat(9000))), true);
  assert.equal(isProbablyText(enc("a" + "é".repeat(9000))), true);
  assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 65])), "A");
  assert.equal(decodeText(enc("naïve 📦")), "naïve 📦");
  assert.equal(decodeText(new Uint8Array([65, 0])), null);
  assert.equal(decodeText(new Uint8Array([0xc3])), null);
});

test(
  "unzip accepts our archives",
  { skip: !have("unzip", "-v") },
  async (t) => {
    const dir = temp(t);
    const file = join(dir, "a.zip");
    writeFileSync(file, await zipFiles(sample, { now }));
    execFileSync("unzip", ["-tq", file]);
    assert.deepEqual(
      new Uint8Array(execFileSync("unzip", ["-p", file, "bin.dat"])),
      sample[2].data,
    );
  },
);

test("we read what zip writes", { skip: !have("zip", "-v") }, async (t) => {
  const dir = temp(t);
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "é.txt"), "content ".repeat(100));
  writeFileSync(join(dir, "b.txt"), "b");
  execFileSync("zip", ["-qr", "out.zip", "sub", "b.txt"], { cwd: dir });
  const out = await unzipFiles(readFileSync(join(dir, "out.zip")));
  assert.deepEqual(out.map((e) => [e.path, decodeText(e.data)]).sort(), [
    ["b.txt", "b"],
    ["sub/é.txt", "content ".repeat(100)],
  ]);
});

test(
  "python cross-check, with data descriptors",
  { skip: !have("python3", "--version") },
  async (t) => {
    const dir = temp(t);
    const ours = join(dir, "ours.zip");
    writeFileSync(ours, await zipFiles(sample, { now }));
    const listed = python(
      t,
      `import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print(json.dumps([[i.filename, i.file_size, list(i.date_time)] for i in z.infolist()]))`,
      ours,
    );
    assert.deepEqual(
      JSON.parse(listed),
      sample.map((e) => [e.path, sampleBytes(e).length, [2026, 1, 2, 3, 4, 6]]),
    );
    // An unseekable stream makes Python write data descriptors.
    const theirs = python(
      t,
      `import sys, zipfile
class S:
    def write(self, b): return sys.stdout.buffer.write(b)
    def flush(self): sys.stdout.buffer.flush()
z = zipfile.ZipFile(S(), "w", zipfile.ZIP_DEFLATED)
z.writestr("d/é.txt", "data " * 1000)
z.writestr("two", "2")
z.comment = b"a comment"
z.close()`,
    );
    const out = await unzipFiles(theirs);
    assert.deepEqual(
      out.map((e) => [e.path, decodeText(e.data)]),
      [
        ["d/é.txt", "data ".repeat(1000)],
        ["two", "2"],
      ],
    );
  },
);
