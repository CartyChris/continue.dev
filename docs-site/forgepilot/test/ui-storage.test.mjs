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

test("a nearly full device keeps the work and drops old history", async () => {
  const db = fakeIndexedDB();
  const page = await start(db);
  page.app.run(`setFiles({ "a.txt": "x".repeat(50000) }); snapshot("one")`);
  page.app.run(`setFiles({ "a.txt": "y".repeat(50000) }); snapshot("two")`);
  // The error comes with the request; the transaction has none yet.
  db.faults.put = new DOMException("full", "QuotaExceededError");
  db.faults.put.max = 120000;
  await edit(page, "b.txt", "new");
  assert.equal(storedFiles(db)["b.txt"], "new");
  assert.equal(JSON.parse(db.records.get("state")).checkpoints.length, 1);
  assert.equal(page.app.store.problem, null);
  page.close();
});

/* ---------- two tabs ---------- */
/** What tabs of one browser share: a store, locks and channels. */
function fakeBrowser({ locks = true, channels = true } = {}) {
  const db = fakeIndexedDB();
  let holder = null;
  const lockManager = {
    async request(_name, options, work) {
      if (holder && options.ifAvailable) return work(null);
      holder?.reject(new DOMException("stolen", "AbortError"));
      return new Promise((resolve, reject) => {
        holder = { reject };
        Promise.resolve(work({})).then(resolve, reject);
      });
    },
  };
  const open = new Set();
  class Channel {
    constructor() {
      open.add(this);
    }
    postMessage(data) {
      for (const other of open)
        if (other !== this) queueMicrotask(() => other.onmessage?.({ data }));
    }
  }
  const tab = async () => {
    const page = await start(db, {
      globals: {
        navigator: {
          userAgent: "x",
          ...(locks && { locks: lockManager }),
        },
        ...(channels && { BroadcastChannel: Channel }),
      },
    });
    page.reloads = 0;
    page.window.location.reload = () => (page.reloads += 1);
    return page;
  };
  return { db, tab };
}
async function deleteEverything(page) {
  page.click("#deleteEverything");
  page.type("dialog.ask input", "delete");
  [...page.$$("dialog.ask button")]
    .find((button) => button.textContent === "Delete everything")
    .click();
  await page.tick(20);
}
const change = (page) =>
  page.app.run(`setFiles(withFile(state.files, "late.txt", "late"))`);

for (const [name, from] of [
  ["the tab that saves", 0],
  ["a tab that does not save", 1],
])
  test(`deleting everything in ${name} stops the other tab for good`, async () => {
    const { db, tab } = fakeBrowser();
    const tabs = [await tab(), await tab()];
    await edit(tabs[0], "mine.txt", "1");
    assert.deepEqual(
      tabs.map((page) => page.app.store.readOnly),
      [false, true],
    );
    const here = tabs[from];
    const other = tabs[1 - from];
    change(other); // waits to be saved
    await deleteEverything(here);
    assert.equal(here.reloads, 1);
    assert.equal(other.reloads, 1);
    assert.equal(other.app.store.readOnly, true);
    assert.doesNotMatch(here.$("#toast").textContent, /moved to another tab/);
    change(other);
    await tabs[0].tick(300);
    for (const page of tabs) {
      page.window.dispatchEvent(new page.window.Event("pagehide"));
      await page.tick();
    }
    assert.equal(db.records.size, 0);
    for (const page of tabs) {
      assert.deepEqual(page.errors, []);
      page.close();
    }
  });

test("without locks and channels the other tab still never writes again", async () => {
  const { db, tab } = fakeBrowser({ locks: false, channels: false });
  const here = await tab();
  const other = await tab();
  await edit(other, "mine.txt", "1");
  change(other);
  await deleteEverything(here);
  assert.equal(here.reloads, 1);
  change(other);
  await other.app.save(true);
  assert.equal(db.records.size, 0);
  assert.match(other.app.store.problem.text, /in another tab.*not saved/);
  here.close();
  other.close();
});

test("a write that is trying again stops when the tab may not save", async () => {
  const { db, tab } = fakeBrowser();
  const page = await tab();
  change(page);
  db.faults.dropped = true; // so it opens the store again first
  const writing = page.app.save(true);
  page.app.store.readOnly = true;
  await writing;
  assert.equal(db.records.size, 0);
  assert.equal(page.app.store.problem, null);
  page.close();
});

test("a failed delete never leaves two tabs saving", async () => {
  const { db, tab } = fakeBrowser();
  const first = await tab();
  const second = await tab();
  await edit(first, "mine.txt", "1");
  db.faults.clear = new Error("blocked");
  await deleteEverything(second);
  assert.match(second.$("#toast").textContent, /Nothing was deleted/);
  assert.equal(second.reloads, 0);
  assert.equal(first.reloads, 0);
  assert.equal(second.app.store.readOnly, true);
  assert.equal(first.app.store.readOnly, true);
  assert.equal(first.app.store.problem.action, "Use this tab");
  assert.equal(storedFiles(db)["mine.txt"], "1");
  first.close();
  second.close();
});

/* ---------- asking the browser to keep the work ---------- */
const safari =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const firefox =
  "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";
for (const [name, userAgent, wanted] of [
  ["Safari", safari, 1],
  ["Firefox", firefox, 0],
])
  test(`${name}: keeping the work is asked for ${wanted} times`, async () => {
    let asked = 0;
    const userActivation = { hasBeenActive: false };
    const persist = async () => {
      asked += 1;
      throw new Error("not now");
    };
    const db = fakeIndexedDB();
    const page = await start(db, {
      globals: {
        navigator: { userAgent, storage: { persist }, userActivation },
      },
    });
    await page.tick(300);
    assert.equal(asked, 0, "nothing was changed yet");
    userActivation.hasBeenActive = true;
    db.faults.put = new Error("odd");
    await edit(page, "a.txt", "1");
    assert.equal(asked, 0, "nothing was saved yet");
    db.faults.put = null;
    await edit(page, "a.txt", "2");
    assert.equal(asked, wanted);
    await edit(page, "a.txt", "3");
    assert.equal(asked, wanted);
    assert.deepEqual(page.errors, []);
    page.close();
  });

test("a store that will not open is not reported as deleted", async () => {
  const page = await start(undefined, { seed: { "forgepilot-store": "idb" } });
  await assert.rejects(page.app.run("panelDeleteAll()"), /could not be opened/);
  assert.equal(page.window.localStorage.getItem("forgepilot-store"), "idb");
  page.close();
});
