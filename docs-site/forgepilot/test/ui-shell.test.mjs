import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { bootUi } from "./helpers/ui.mjs";

// Functions of the other parts. Every test replaces the ones it watches, so
// the tests also pass on the whole interface.
const others = [
  "openAssistant",
  "newChat",
  "shareChat",
  "undoLastChange",
  "openFile",
  "runFile",
  "openPreview",
  "openImport",
  "newFile",
  "exportZip",
  "exportWorkspaceFile",
  "detectLocal",
];
const stubs = others.map((name) => `function ${name}() {}`).join("\n");

async function boot(t, options = {}) {
  const page = await bootUi({
    parts: ["08", "80", "82", "84", "86"],
    stubs,
    ...options,
  });
  t.after(() => page.close());
  page.window.calls = [];
  for (const name of others)
    page.app.run(
      `${name} = (...args) => { calls.push([${JSON.stringify(name)}, ...args]); }`,
    );
  page.calls = () => JSON.parse(JSON.stringify(page.window.calls));
  page.shown = () =>
    page.$$(".view").filter((view) => !view.classList.contains("hidden"));
  page.dialog = () => page.$("dialog[open]");
  page.pick = (label) => {
    const button = page
      .$$("dialog[open] button")
      .find((node) => node.textContent.includes(label));
    assert.ok(button, `no "${label}" in the dialog`);
    button.click();
  };
  page.touch = (type, target, x, y) => {
    const point = { clientX: x, clientY: y };
    target.dispatchEvent(
      new page.window.TouchEvent(type, {
        bubbles: true,
        touches: type === "touchend" ? [] : [point],
        changedTouches: [point],
      }),
    );
  };
  page.drag = (target, from, to) => {
    page.touch("touchstart", target, ...from);
    page.touch("touchmove", target, ...to);
    page.touch("touchend", target, ...to);
  };
  return page;
}
const clean = (page) => assert.deepEqual(page.errors, []);
const session = (id, title, content, updatedAt = Date.now(), cost = 0) => ({
  id,
  title,
  mode: "chat",
  cost,
  createdAt: updatedAt,
  updatedAt,
  messages: content ? [{ role: "user", content, at: updatedAt }] : [],
});

/* ---------- icons ---------- */
test("every promised icon is a hidden 20px svg, others throw", async (t) => {
  const page = await boot(t);
  const names =
    "send stop plus close menu more copy apply insert edit trash refresh undo " +
    "play eye file folder search image mic share download upload pin check " +
    "chevron branch gear lock";
  for (const name of names.split(" ")) {
    const svg = page.window.icon(name);
    assert.equal(svg.tagName, "svg");
    assert.equal(svg.getAttribute("width"), "20");
    assert.equal(svg.getAttribute("stroke"), "currentColor");
    assert.equal(svg.getAttribute("aria-hidden"), "true");
    assert.ok(svg.querySelector("path").getAttribute("d"));
  }
  for (const name of ["nope", "constructor", "__proto__"])
    assert.throws(() => page.window.icon(name), /No icon/);
  clean(page);
});

/* ---------- views ---------- */
test("the dock and its More sheet reach every view", async (t) => {
  const page = await boot(t);
  const seen = new Set();
  for (const button of page.$$(".mobile-dock [data-view]")) {
    button.click();
    assert.equal(button.getAttribute("aria-current"), "page");
    assert.equal(page.shown().length, 1);
    seen.add(page.shown()[0].id);
  }
  assert.ok(!page.$("#dockMore").classList.contains("active"));
  for (const label of ["Arena", "Docs and rules", "History", "Settings"]) {
    page.click("#dockMore");
    page.pick(label);
    await page.tick();
    assert.equal(page.dialog(), null);
    assert.equal(page.$("#viewTitle").textContent, label);
    assert.ok(page.$("#dockMore").classList.contains("active"));
    seen.add(page.shown()[0].id);
  }
  assert.deepEqual(
    [...seen].sort(),
    page
      .$$(".view")
      .map((view) => view.id)
      .sort(),
  );
  clean(page);
});

test("More also imports, exports and explains installing", async (t) => {
  const page = await boot(t);
  page.click("#dockMore");
  page.pick("Import");
  page.click("#dockMore");
  page.pick("Export");
  page.pick("Project files");
  page.click("#exportBtn");
  page.pick("Whole workspace");
  assert.deepEqual(page.calls(), [
    ["openImport"],
    ["exportZip"],
    ["exportWorkspaceFile"],
  ]);
  page.click("#dockMore");
  page.pick("Install help");
  assert.match(page.dialog().textContent, /Home/);
  clean(page);
});

test("the side menu reaches every view and buttons have names", async (t) => {
  const page = await boot(t);
  const buttons = page.$$(".nav [data-view]");
  assert.equal(buttons.length, page.$$(".view").length);
  for (const button of buttons) {
    button.click();
    assert.equal(page.shown()[0].id, `${button.dataset.view}View`);
    assert.ok(button.getAttribute("aria-label"));
  }
  for (const button of page.$$(".toolbar button, .mobile-dock button"))
    assert.equal(button.getAttribute("type"), "button");
  clean(page);
});

/* ---------- top bar ---------- */
test("the top bar shows and changes model, provider and mode", async (t) => {
  const page = await boot(t, {
    state: {
      provider: "openrouter",
      sessionId: "a",
      sessions: [session("a", "One", "hi", Date.now(), 0.0123)],
      settings: { spendLimit: 2 },
    },
  });
  assert.equal(page.$("#miniModel").textContent, "OpenRouter Auto");
  assert.equal(page.$("#costMetric").textContent, "$0.0123");
  assert.match(page.$("#costNote").textContent, /limit \$2\.00/);
  assert.equal(page.$("#modelCount").textContent, "2");

  page.click("#miniMode");
  page.pick("Agent");
  assert.equal(page.app.state.mode, "agent");
  assert.equal(page.$("#miniMode").textContent, "Agent");
  page.click("#miniProvider");
  page.pick("Local");
  assert.equal(page.app.state.provider, "ollama");
  assert.equal(page.$("#miniModel").textContent, "Choose a model");
  page.click("#miniModel");
  assert.equal(page.shown()[0].id, "modelsView");
  page.click("#newChatBtn");
  assert.deepEqual(page.calls(), [["newChat"]]);
  clean(page);
});

test("a hostile model name stays text", async (t) => {
  const page = await boot(t, {
    state: {
      provider: "openrouter",
      selectedModel: "x",
      models: [{ id: "x", name: "<img src=x onerror=alert(1)>" }],
    },
  });
  assert.equal(page.$("#miniModel img"), null);
  assert.match(page.$("#miniModel").textContent, /<img/);
  clean(page);
});

test("both Stop buttons show while a task runs, and stop it", async (t) => {
  const page = await boot(t);
  for (const selector of ["#topStop", "#stopBtn"]) {
    const hidden = () => page.$(selector).classList.contains("hidden");
    assert.ok(hidden());
    page.app.run('globalThis.task = beginTask("The agent")');
    assert.ok(!hidden());
    assert.equal(page.$("#statusText").textContent, "The agent is running");
    assert.ok(page.$("#statusDot").classList.contains("busy"));
    page.click(selector);
    assert.ok(page.window.task.signal.aborted);
    page.window.task.end();
    assert.ok(hidden());
    assert.equal(page.$("#statusText").textContent, "Ready");
  }
  assert.equal(page.$("#statusText").getAttribute("aria-live"), "polite");
  clean(page);
});

test("work that is not saved stays in the status line until solved", async (t) => {
  const page = await boot(t);
  const status = () => page.$("#statusText").textContent;
  const button = page.$("#statusAction");
  const shown = () => !button.classList.contains("hidden");
  assert.ok(!shown());
  page.window.ran = 0;
  page.app.run(
    'storeProblem("Nothing is saved.", "Reload", () => { ran += 1; })',
  );
  assert.equal(status(), "Nothing is saved.");
  assert.ok(shown());
  assert.equal(button.textContent, "Reload");
  assert.ok(page.$(".status").classList.contains("problem"));
  assert.ok(page.$("#appRoot").classList.contains("has-problem"));
  button.click();
  assert.equal(page.window.ran, 1);

  // A task does not hide it, and neither does drawing everything again.
  page.app.run('globalThis.task = beginTask("The agent")');
  page.app.render();
  assert.equal(status(), "Nothing is saved.");
  assert.ok(!page.$("#topStop").classList.contains("hidden"));
  page.window.task.end();

  page.app.store.problem = null;
  page.app.render("busy");
  assert.equal(status(), "Ready");
  assert.ok(!shown());
  assert.ok(!page.$(".status").classList.contains("problem"));
  assert.ok(!page.$("#appRoot").classList.contains("has-problem"));
  clean(page);
});

// The DOM here has no layout. A track that is `1fr` or left out grows with the
// longest word in it, which is what pushed panels out of the screen.
test("no grid can be widened by a long word", async () => {
  const sheets = ["styles.css", ...["20-chat", "30-agent", "80-shell"]].map(
    (name) => (name.endsWith(".css") ? name : `styles/${name}.css`),
  );
  const rules = [];
  for (const sheet of sheets) {
    const url = new URL(`../src/${sheet}`, import.meta.url);
    const css = (await readFile(url, "utf8")).replace(/\/\*[^]*?\*\//g, "");
    for (const [, selectors, body] of css.matchAll(/([^{};]+)\{([^{}]*)\}/g))
      for (const selector of selectors.split(","))
        rules.push({ sheet, selector: selector.trim(), body });
  }
  const tracks = rules.filter(({ body }) => /grid-template-columns/.test(body));
  const bare = tracks.filter(({ body }) => {
    const [, value] = /grid-template-columns:([^;]*)/.exec(body);
    return /\dfr/.test(value.replace(/minmax\([^()]*\)/g, ""));
  });
  const names = (list) => list.map((r) => `${r.sheet} ${r.selector}`);
  assert.deepEqual(names(bare), []);
  const open = rules.filter(
    ({ selector, body }) =>
      /display: grid/.test(body) &&
      !/place-items: center|justify-items: center/.test(body) &&
      !tracks.some((rule) => rule.selector === selector),
  );
  assert.deepEqual(names(open), []);
});

test("the theme and animation settings are applied", async (t) => {
  const page = await boot(t, {
    state: { settings: { theme: "light", animations: false } },
  });
  const colour = () => page.$('meta[name="theme-color"]').content;
  assert.equal(page.document.body.dataset.theme, "light");
  assert.ok(page.document.body.classList.contains("no-anim"));
  assert.equal(colour(), "#eef1f8");
  page.app.run("shellToggleTheme()");
  assert.equal(page.app.state.settings.theme, "dark");
  assert.equal(page.document.body.dataset.theme, "dark");
  assert.equal(colour(), "#080b16");
  clean(page);
});

/* ---------- sheets ---------- */
test("a sheet closes in every way and gives the focus back", async (t) => {
  const page = await boot(t);
  const opener = page.$("#miniMode");
  const inner = () => page.$("dialog[open] .sheet-inner");
  const ways = {
    escape: () => page.press("dialog[open]", "Escape"),
    outside: () => page.dialog().click(),
    cancel: () => page.pick("Cancel"),
    swipe: () => page.drag(inner(), [100, 100], [100, 220]),
  };
  for (const [name, close] of Object.entries(ways)) {
    opener.focus();
    opener.click();
    assert.ok(page.dialog(), name);
    assert.notEqual(page.document.activeElement, opener);
    close();
    await page.tick();
    assert.equal(page.$(".sheet-dialog"), null, name);
    assert.equal(page.document.activeElement, opener, name);
  }
  opener.click();
  page.drag(inner(), [100, 100], [100, 130]);
  assert.ok(page.dialog(), "a short drag does not close it");
  inner().scrollTop = 40;
  page.drag(inner(), [100, 100], [100, 300]);
  assert.ok(page.dialog(), "scrolling back up does not close it");
  assert.equal(page.app.state.mode, "chat");
  clean(page);
});

test("sheet items take icon names, emoji and hostile text", async (t) => {
  const page = await boot(t);
  page.window.openSheet([
    { label: "<b>x</b>", detail: "<i>y</i>", icon: "trash", danger: true },
    { label: "Two", icon: "📚" },
    { label: "Three" },
  ]);
  const [one, two] = page.$$(".sheet-item");
  assert.ok(one.querySelector("svg"));
  assert.ok(one.classList.contains("danger"));
  assert.equal(one.querySelector("i"), null);
  assert.match(one.textContent, /<b>x<\/b><i>y<\/i>/);
  assert.match(two.textContent, /📚/);
  clean(page);
});

/* ---------- palette ---------- */
const search = (page, text) => {
  if (!page.$("#palette")) page.click("#paletteBtn");
  page.type("#paletteInput", text);
  return page
    .$$(".palette-option")
    .map((option) => option.querySelector("b").textContent);
};
const enter = async (page) => {
  page.press("#paletteInput", "Enter");
  await page.tick();
};

test("the palette finds a file and a chat", async (t) => {
  const page = await boot(t, {
    state: {
      files: { "src/app.js": "", "src/greet.js": "", "docs/a.md": "" },
      sessionId: "b",
      sessions: [
        session("a", "Parser", "why does <b>tokenize</b> fail"),
        session("b", "Other", "hello"),
      ],
    },
  });
  assert.equal(search(page, "grt")[0], "src/greet.js");
  await enter(page);
  assert.equal(page.$("#palette"), null);
  assert.equal(page.shown()[0].id, "workspaceView");
  assert.deepEqual(page.calls().at(-1), ["openFile", "src/greet.js"]);

  assert.deepEqual(search(page, "tokenize"), ["Parser"]);
  assert.match(page.$(".palette-option").textContent, /<b>tokenize<\/b>/);
  page.click(".palette-option");
  await page.tick();
  assert.equal(page.app.state.sessionId, "a");
  assert.deepEqual(page.calls().at(-1), ["openAssistant", true]);

  assert.deepEqual(search(page, "zzqqxx"), []);
  assert.match(page.$("#paletteList").textContent, /Nothing found/);
  await enter(page);
  assert.ok(page.$("#palette"), "Enter on nothing keeps it open");
  clean(page);
});

test("the palette runs actions and changes the mode", async (t) => {
  const page = await boot(t);
  const run = async (text) => {
    search(page, text);
    await enter(page);
  };
  await run("new chat");
  await run("new file");
  await run("import");
  await run("run tests");
  await run("preview");
  assert.deepEqual(page.calls(), [
    ["newChat"],
    ["newFile"],
    ["openImport"],
    ["runFile", "src/greet.test.js"],
    ["openPreview"],
  ]);
  await run("plan mode");
  assert.equal(page.app.state.mode, "plan");
  await run("light theme");
  assert.equal(page.app.state.settings.theme, "light");
  await run("history");
  assert.equal(page.shown()[0].id, "historyView");

  assert.ok(!search(page, "stop").includes("Stop Chat"));
  page.press("#palette", "Escape");
  await page.tick();
  page.app.run('globalThis.task = beginTask("Chat")');
  await run("stop");
  assert.ok(page.window.task.signal.aborted);
  page.window.task.end();
  clean(page);
});

test("arrows move through the palette and wrap around", async (t) => {
  const page = await boot(t);
  page.click("#paletteBtn");
  assert.equal(page.document.activeElement.id, "paletteInput");
  const options = page.$$(".palette-option");
  const chosen = () =>
    page.$$('.palette-option[aria-selected="true"]').map((o) => o.id);
  assert.deepEqual(chosen(), [options[0].id]);
  assert.equal(page.press("#paletteInput", "ArrowDown"), false);
  assert.deepEqual(chosen(), [options[1].id]);
  assert.equal(
    page.$("#paletteInput").getAttribute("aria-activedescendant"),
    options[1].id,
  );
  page.press("#paletteInput", "ArrowUp");
  page.press("#paletteInput", "ArrowUp");
  assert.deepEqual(chosen(), [options.at(-1).id]);
  assert.equal(page.press("#paletteInput", "ArrowLeft"), true);
  const writing = { keyCode: 229 };
  assert.equal(page.press("#paletteInput", "Enter", writing), true);
  assert.ok(page.dialog(), "Enter that ends a word runs nothing");
  clean(page);
});

test("shortcuts work, and leave text editing alone", async (t) => {
  const page = await boot(t);
  assert.equal(page.press("body", "k", { ctrlKey: true }), false);
  assert.ok(page.$("#palette"));
  page.press("#paletteInput", "k", { ctrlKey: true });
  await page.tick();
  assert.equal(page.$("#palette"), null);
  page.press("body", "P", { metaKey: true, shiftKey: true });
  assert.ok(page.$("#palette"));
  page.press("#palette", "Escape");
  await page.tick();
  page.press("body", "b", { ctrlKey: true });
  assert.equal(page.shown()[0].id, "workspaceView");
  page.$("#assistantPanel").classList.add("collapsed");
  page.press("body", "j", { ctrlKey: true });
  assert.deepEqual(page.calls(), [["openAssistant", true]]);

  assert.equal(page.press("#prompt", "?"), true);
  assert.equal(page.dialog(), null);
  // Ctrl+Alt is how some keyboards type { and @.
  for (const [key, keys] of [
    ["k", { ctrlKey: true, altKey: true }],
    ["z", { ctrlKey: true }],
    ["f", { metaKey: true }],
    ["k", {}],
  ])
    assert.equal(page.press("#prompt", key, keys), true);
  assert.equal(page.dialog(), null);

  page.press("body", "?", { shiftKey: true });
  assert.match(page.dialog().textContent, /Keyboard shortcuts/);
  page.press("dialog[open]", "k", { ctrlKey: true });
  assert.equal(page.$("#palette"), null, "not on top of another dialog");
  clean(page);
});

test("on a Mac, Ctrl+K stays with the text field", async (t) => {
  const page = await boot(t, {
    globals: { navigator: { userAgent: "Macintosh" } },
  });
  for (const key of ["k", "b", "j"])
    assert.equal(page.press("#prompt", key, { ctrlKey: true }), true);
  assert.equal(page.press("#prompt", "k", { metaKey: true }), false);
  assert.ok(page.$("#palette"));
  clean(page);
});

/* ---------- gestures ---------- */
test("a sideways swipe changes the view, other drags do not", async (t) => {
  const page = await boot(t);
  const area = page.$("#viewTitle");
  const view = () => page.shown()[0].id;
  page.drag(area, [300, 100], [100, 110]);
  assert.equal(view(), "workspaceView");
  page.drag(area, [100, 100], [300, 110]);
  assert.equal(view(), "chatView");
  page.drag(area, [100, 100], [300, 110]);
  assert.equal(view(), "chatView", "there is nothing before the first view");
  page.drag(area, [300, 100], [200, 200]);
  page.drag(area, [300, 100], [260, 100]);
  page.drag(area, [380, 100], [100, 100]);
  page.drag(page.$("#miniModel"), [300, 100], [100, 100]);

  const box = page.document.createElement("div");
  box.style.overflowX = "auto";
  box.scrollWidth = 900;
  box.clientWidth = 300;
  for (const tag of ["p", "pre", "td", "textarea"]) {
    const holder = page.document.createElement(tag === "td" ? "table" : "div");
    const node = page.document.createElement(tag);
    holder.append(node);
    (tag === "p" ? box : page.$("#chatView")).append(holder);
    if (tag === "p") page.$("#chatView").append(box);
    page.drag(node, [300, 100], [100, 100]);
    assert.equal(view(), "chatView", tag);
  }
  clean(page);
});

test("the keyboard height is known, zooming is not a keyboard", async (t) => {
  const page = await boot(t);
  const { visualViewport, Event } = page.window;
  const kb = (height, scale = 1) => {
    Object.assign(visualViewport, { height, scale });
    visualViewport.dispatchEvent(new Event("resize"));
    return page.document.documentElement.style.getPropertyValue("--kb");
  };
  assert.equal(kb(544), "300px");
  assert.ok(page.document.body.classList.contains("kb-open"));
  assert.equal(kb(422, 2), "0px");
  assert.equal(kb(844), "0px");
  assert.ok(!page.document.body.classList.contains("kb-open"));
  clean(page);
});

/* ---------- first run ---------- */
const firstRun = { seed: { "forgepilot-welcomed": "" } };
const welcomed = (page) =>
  page.window.localStorage.getItem("forgepilot-welcomed");

test("the first run asks once which model to use", async (t) => {
  const page = await boot(t, firstRun);
  assert.equal(page.dialog().id, "welcome");
  assert.equal(page.$$("#welcome button").length, 3);
  page.click("#welcomeLocal");
  await page.tick();
  assert.equal(page.$("#welcome"), null);
  assert.equal(welcomed(page), "1");
  assert.equal(page.app.state.provider, "ollama");
  assert.equal(page.shown()[0].id, "modelsView");
  assert.deepEqual(page.calls(), [["detectLocal"]]);
  clean(page);
});

test("the first run leads to the OpenRouter key", async (t) => {
  const page = await boot(t, firstRun);
  page.click("#welcomeCloud");
  await page.tick();
  assert.equal(page.app.state.provider, "openrouter");
  assert.equal(page.document.activeElement.id, "openRouterKey");
  clean(page);
});

test("looking around first changes nothing, and it is not shown again", async (t) => {
  const page = await boot(t, firstRun);
  page.click("#startBtn");
  await page.tick();
  assert.equal(welcomed(page), "1");
  assert.equal(page.shown()[0].id, "chatView");
  clean(page);
  for (const seed of [
    { "forgepilot-welcomed": "1" },
    { "forgepilot-welcomed": "", "forgepilot-local-v2-welcomed": "1" },
  ]) {
    const again = await boot(t, { seed });
    assert.equal(again.$("#welcome"), null);
    clean(again);
  }
});

/* ---------- installing and offline ---------- */
const folder = new URL("../../public/forgepilot-local/", import.meta.url);

test("the manifest is linked and stays inside its folder", async (t) => {
  const page = await boot(t);
  const link = page.$('link[rel="manifest"]').getAttribute("href");
  const manifest = JSON.parse(await readFile(new URL(link, folder), "utf8"));
  const base = "https://a.test/sub/forgepilot-local/";
  assert.ok(new URL(manifest.start_url, base).href.startsWith(base));
  assert.equal(new URL(manifest.scope, base).href, base);
  assert.deepEqual(
    manifest.icons.map((entry) => entry.purpose),
    ["any", "maskable"],
  );
  for (const { src } of manifest.icons) {
    assert.match(src, /^data:image\/svg\+xml,/);
    assert.match(decodeURIComponent(src), /<\/svg>$/);
  }
  clean(page);
});

function workerHost(register) {
  const target = new EventTarget();
  target.register = register;
  return target;
}
async function pwaPage(t, url, register) {
  const serviceWorker = workerHost(register);
  const page = await boot(t, {
    url,
    globals: { navigator: { userAgent: "x", serviceWorker } },
  });
  return { page, serviceWorker };
}

test("the worker is registered only on https and this computer", async (t) => {
  const urls = {
    "https://a.test/forgepilot-local/": 1,
    "http://localhost:3005/forgepilot-local/": 1,
    "http://127.0.0.1:80/x/": 1,
    "http://a.test/x/": 0,
    "http://localhost.a.test/x/": 0,
    "file:///home/me/index.html": 0,
  };
  for (const [url, wanted] of Object.entries(urls)) {
    let count = 0;
    const { page } = await pwaPage(t, url, async (script) => {
      count += 1;
      assert.equal(script, "sw.js");
      throw new Error("refused");
    });
    assert.equal(count, wanted, url);
    clean(page);
  }
});

test("a new version offers to reload, other messages do not", async (t) => {
  const { page, serviceWorker } = await pwaPage(t, undefined, async () => ({}));
  const say = (data) =>
    serviceWorker.dispatchEvent(new MessageEvent("message", { data }));
  say({ type: "other" });
  say(null);
  assert.ok(!page.$("#toast").classList.contains("show"));
  say({ type: "forgepilot-new-version" });
  assert.match(page.$("#toast").textContent, /New version ready/);
  assert.equal(page.$("#toast button").textContent, "Reload");
  clean(page);
});

test("a new version found while the page was still starting is told", async (t) => {
  const { page, serviceWorker } = await pwaPage(
    t,
    undefined,
    () => new Promise(() => {}),
  );
  const data = { type: "forgepilot-new-version" };
  serviceWorker.dispatchEvent(new MessageEvent("message", { data }));
  assert.match(page.$("#toast").textContent, /New version ready/);
  clean(page);
});

/** Runs sw.js with fake caches. `server` answers, or throws when offline. */
async function startWorker(server, existing = {}) {
  const boxes = new Map(
    Object.entries(existing).map(([name, items]) => [
      name,
      new Map(Object.entries(items).map(([k, v]) => [k, new Response(v)])),
    ]),
  );
  const listeners = {};
  const fetched = [];
  const timers = [];
  const told = [];
  const self = {
    location: new URL("https://a.test/sub/forgepilot-local/sw.js"),
    addEventListener: (type, handler) => (listeners[type] = handler),
    skipWaiting() {},
    clients: {
      claim: async () => {},
      get: async (id) => ({
        postMessage: (data) => told.push([id, data.type]),
      }),
    },
  };
  vm.runInNewContext(await readFile(new URL("sw.js", folder), "utf8"), {
    self,
    URL,
    Response,
    Promise,
    setTimeout: (run, ms) => timers.push({ run, ms }),
    caches: {
      keys: async () => [...boxes.keys()],
      delete: async (name) => boxes.delete(name),
      async open(name) {
        if (!boxes.has(name)) boxes.set(name, new Map());
        const box = boxes.get(name);
        return {
          put: async (key, response) => void box.set(key, response),
          match: async (key) => box.get(key)?.clone(),
        };
      },
    },
    async fetch(request, options) {
      const url = String(request.url ?? request);
      fetched.push({ url, ...options });
      return server.answer(url);
    },
  });
  const send = async (type, fields = {}, ready = () => {}) => {
    const waits = [];
    let response;
    listeners[type]({
      ...fields,
      waitUntil: (promise) => waits.push(promise),
      respondWith: (promise) => (response = promise),
    });
    const result = response && (await response);
    ready(result);
    await Promise.all(waits);
    return result;
  };
  return {
    boxes,
    fetched,
    timers,
    told,
    send,
    get: (url, method = "GET", ready) =>
      send(
        "fetch",
        { request: { url, method }, resultingClientId: "tab" },
        ready,
      ),
  };
}
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const home = "https://a.test/sub/forgepilot-local/";
const online = (text) => () => new Response(text);
const offline = () => {
  throw new TypeError("offline");
};

test("sw: the page opens offline, under every address it has", async () => {
  const server = { answer: online("one") };
  const worker = await startWorker(server);
  await worker.send("install");
  server.answer = offline;
  for (const url of [home, `${home}index.html`, `${home}?from=home`])
    assert.equal(await (await worker.get(url)).text(), "one", url);
  assert.ok(await worker.get(`${home}manifest.webmanifest`));
});

test("sw: online the new version always wins, and is kept", async () => {
  const server = { answer: online("one") };
  const worker = await startWorker(server);
  await worker.send("install");
  server.answer = online("two");
  assert.equal(await (await worker.get(home)).text(), "two");
  assert.equal(worker.fetched.at(-1).cache, "no-cache");
  server.answer = offline;
  assert.equal(await (await worker.get(home)).text(), "two");
});

test("sw: an error page is never kept, and a broken server is bridged", async () => {
  const server = { answer: online("one") };
  const worker = await startWorker(server);
  await worker.send("install");
  server.answer = () => new Response("gone", { status: 404 });
  assert.equal((await worker.get(home)).status, 404);
  server.answer = () => new Response("down", { status: 503 });
  assert.equal(await (await worker.get(home)).text(), "one");
});

test("sw: a slow network shows the stored page, then tells of a new one", async () => {
  const stalled = () => {
    let finish;
    const body = new ReadableStream({
      start(control) {
        control.enqueue(new TextEncoder().encode("t"));
        finish = () => {
          control.enqueue(new TextEncoder().encode("wo"));
          control.close();
        };
      },
    });
    return [new Response(body), () => finish()];
  };
  const silent = () => {
    let finish;
    const answer = new Promise((resolve) => (finish = resolve));
    return [answer, () => finish(new Response("two"))];
  };
  for (const slow of [silent, stalled]) {
    const server = { answer: online("one") };
    const worker = await startWorker(server);
    await worker.send("install");
    const [answer, finish] = slow();
    server.answer = () => answer;
    let shown = null;
    const all = worker.get(home, "GET", (response) => (shown = response));
    await tick(10);
    assert.equal(shown, null);
    assert.deepEqual(
      worker.timers.map(({ ms }) => ms),
      [4000],
    );
    worker.timers[0].run();
    await tick(10);
    assert.equal(await shown.text(), "one");
    assert.deepEqual(worker.told, []);
    finish();
    await all;
    assert.deepEqual(worker.told, [["tab", "forgepilot-new-version"]]);
    server.answer = offline;
    assert.equal(await (await worker.get(home)).text(), "two");
  }
});

test("sw: a slow network with nothing new says nothing", async () => {
  const server = { answer: online("one") };
  const worker = await startWorker(server);
  await worker.send("install");
  let finish;
  server.answer = () => new Promise((resolve) => (finish = resolve));
  const all = worker.get(home);
  await tick(10);
  worker.timers[0]?.run();
  await tick(10);
  finish(new Response("one"));
  assert.equal(await (await all).text(), "one");
  // A network that is quick again is not told about either.
  server.answer = online("two");
  assert.equal(await (await worker.get(home)).text(), "two");
  assert.deepEqual(worker.told, []);
});

test("sw: with nothing stored it waits for the network", async () => {
  const worker = await startWorker({ answer: online("one") });
  assert.equal(await (await worker.get(home)).text(), "one");
  assert.deepEqual(worker.timers, []);
});

test("sw: with nothing stored, offline fails as it would without it", async () => {
  const worker = await startWorker({ answer: offline });
  await assert.rejects(worker.get(home), /offline/);
});

test("sw: other sites, other files and POST are untouched", async () => {
  const worker = await startWorker({ answer: online("x") });
  for (const [url, method] of [
    ["https://openrouter.ai/api/v1/models"],
    ["http://127.0.0.1:11434/api/tags"],
    ["https://a.test/"],
    ["https://a.test/sub/forgepilot-local/other.json"],
    [home, "POST"],
    [`${home}index.html`, "HEAD"],
  ])
    assert.equal(await worker.get(url, method), undefined, url);
  assert.deepEqual(worker.fetched, []);
  assert.equal(worker.boxes.size, 0);
});

test("sw: it deletes only its own old copies", async () => {
  const worker = await startWorker(
    { answer: online("one") },
    { "forgepilot-local-v1": {}, "other-app": {}, forgepilot: {} },
  );
  await worker.send("install");
  await worker.send("activate");
  assert.deepEqual([...worker.boxes.keys()].sort(), [
    "forgepilot",
    "forgepilot-local-v3",
    "other-app",
  ]);
});

test("sw: an open page is told when the server has a newer one", async () => {
  const server = { answer: online("one") };
  const worker = await startWorker(server);
  await worker.send("install");
  const told = [];
  const check = (type = "forgepilot-check") =>
    worker.send("message", {
      data: { type },
      source: { postMessage: (data) => told.push(data.type) },
    });
  await check();
  server.answer = offline;
  await check();
  assert.deepEqual(told, []);
  server.answer = online("two");
  await check("something else");
  assert.deepEqual(told, []);
  await check();
  assert.deepEqual(told, ["forgepilot-new-version"]);
});
