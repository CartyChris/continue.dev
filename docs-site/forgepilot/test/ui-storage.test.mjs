import assert from "node:assert/strict";
import test from "node:test";
import { fakeIndexedDB } from "./helpers/fake-idb.mjs";
import { bootUi } from "./helpers/ui.mjs";

const saved = (files, extra = {}) =>
  JSON.stringify({
    version: 3,
    files,
    active: Object.keys(files)[0],
    ...extra,
  });
const start = (indexedDB, options = {}) =>
  bootUi({ ...options, globals: { indexedDB, ...options.globals } });
const edit = async (page, path, text) => {
  page.app.run(
    `setFiles(withFile(state.files, ${JSON.stringify(path)}, ${JSON.stringify(text)}))`,
  );
  await page.app.save(true);
};
const storedFiles = (db) => JSON.parse(db.records.get("state")).files;

test("work is kept in IndexedDB and comes back", async () => {
  const db = fakeIndexedDB();
  const one = await start(db);
  await edit(one, "mine.txt", "hello");
  assert.equal(storedFiles(db)["mine.txt"], "hello");
  assert.equal(one.window.localStorage.getItem("forgepilot-local-v2"), null);
  one.close();
  const two = await start(db);
  assert.equal(two.app.state.files["mine.txt"], "hello");
  assert.deepEqual(two.errors, []);
  two.close();
});

test("v2 work in localStorage moves over, deleted samples stay deleted", async () => {
  const db = fakeIndexedDB();
  const page = await start(db, {
    seed: {
      "forgepilot-local-v2": JSON.stringify({
        files: { "only.js": "1" },
        agents: [{ name: "Default", prompt: "", model: "openrouter/auto" }],
      }),
    },
  });
  assert.deepEqual(Object.keys(page.app.state.files), ["only.js"]);
  assert.equal(page.app.state.agents[0].model, "");
  await edit(page, "two.js", "2");
  assert.deepEqual(Object.keys(storedFiles(db)), ["only.js", "two.js"]);
  page.close();
});

test("an agent set to OpenRouter Auto on purpose keeps that model", async () => {
  const agents = [{ name: "A", prompt: "", model: "openrouter/auto" }];
  const db = fakeIndexedDB(new Map([["state", saved({ a: "" }, { agents })]]));
  const page = await start(db);
  assert.equal(page.app.state.agents[0].model, "openrouter/auto");
  page.close();
});

test("work that cannot be read is never saved over", async () => {
  const before = saved({ "real.js": "real" });
  const db = fakeIndexedDB(new Map([["state", before]]), {
    get: new Error("read failed"),
  });
  const page = await start(db);
  await page.tick(5);
  assert.match(page.app.store.problem.text, /could not be opened/);
  await edit(page, "x.js", "1");
  assert.equal(db.records.get("state"), before);
  page.close();
});

test("a store that does not open is not replaced by an older copy", async () => {
  const page = await start(undefined, {
    seed: { "forgepilot-store": "idb" },
  });
  await page.tick(5);
  assert.match(page.app.store.problem.text, /could not be opened/);
  await edit(page, "x.js", "1");
  assert.equal(page.window.localStorage.getItem("forgepilot-local-v2"), null);
  page.close();
});

test("a dropped connection is opened again without losing history", async () => {
  const db = fakeIndexedDB();
  const page = await start(db);
  page.app.run('snapshot("first")');
  await edit(page, "a.txt", "1");
  page.app.run('snapshot("second")');
  db.faults.dropped = true;
  await edit(page, "a.txt", "2");
  assert.equal(storedFiles(db)["a.txt"], "2");
  assert.equal(JSON.parse(db.records.get("state")).checkpoints.length, 2);
  assert.equal(page.app.store.problem, null);
  assert.equal(db.opened, 2);
  page.close();
});

test("a full device says so, keeps trying, and recovers", async () => {
  const db = fakeIndexedDB();
  const page = await start(db);
  db.faults.put = new DOMException("full", "QuotaExceededError");
  await edit(page, "a.txt", "1");
  assert.match(page.app.store.problem.text, /no room left/);
  assert.equal(page.app.store.dirty, true);
  db.faults.put = null;
  await page.app.save(true);
  assert.equal(page.app.store.problem, null);
  assert.equal(storedFiles(db)["a.txt"], "1");
  page.close();
});

test("other write errors are not called a full device", async () => {
  const db = fakeIndexedDB();
  const page = await start(db);
  db.faults.put = new Error("odd");
  await edit(page, "a.txt", "1");
  assert.match(page.app.store.problem.text, /could not be saved just now/);
  page.close();
});

test("nothing is written before the saved work was read", async () => {
  const before = saved({ "real.js": "real" });
  const db = fakeIndexedDB(new Map([["state", before]]));
  const page = await start(db);
  page.app.run("bootDone = false");
  await page.app.save(true);
  assert.equal(db.records.get("state"), before);
  assert.equal(page.app.store.dirty, true);
  page.close();
});

test("a second tab says for good that it does not save", async () => {
  const db = fakeIndexedDB();
  const navigatorLocks = {
    request: async (_name, options, work) =>
      (work || options)(options.ifAvailable ? null : {}),
  };
  const page = await start(db, { globals: {}, locks: navigatorLocks });
  page.window.navigator.locks = navigatorLocks;
  page.app.run("claimStore()");
  await page.tick();
  assert.equal(page.app.store.readOnly, true);
  assert.equal(page.app.store.problem.action, "Use this tab");
  page.close();
});

test("an open file that is deleted leaves no other file under the keys", async () => {
  const page = await start(fakeIndexedDB(), {
    state: { files: { "a.js": "1", "b.js": "2" }, active: "a.js" },
  });
  page.app.run('setFiles(withoutFile(state.files, "a.js"))');
  assert.equal(page.app.state.active, "");
  page.close();
});
