import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fakeIndexedDB } from "./helpers/fake-idb.mjs";
import { bootUi, jsonResponse, streamResponse } from "./helpers/ui.mjs";

const KEY = "sk-or-v1-abcdefghijklmnop9876";
const stored = "forgepilot-local-v2-key";
const legacy = "local-ai-workbench-v1.2-key";
const parts = ["08", "50", "55", "60", "65", "70", "75"];
const stubs = `
  const calls_ = (globalThis.__calls = []);
  const note_ = (name) => (...args) => { calls_.push([name, ...args]); };
  const insertIntoPrompt = note_("insert"), openAssistant = note_("assistant"),
    openSheet = note_("sheet"), openFile = note_("openFile"),
    exportWorkspaceFile = note_("export"), exportZip = note_("zip"),
    openImport = note_("import"), chatFollowMainModel = note_("follow");
  let problems_ = [];
  const checkFile = async (path) => { calls_.push(["check", path]); return ""; };
  const currentProblems = () => problems_;
`;
const model = (id, extra = {}) => ({
  id,
  name: id.split("/").at(-1),
  context_length: 100000,
  pricing: { prompt: "0.000001", completion: "0.000002" },
  supported_parameters: ["tools"],
  architecture: { input_modalities: ["text"] },
  ...extra,
});

const mine =
  "#modelsView, #docsView, #agentsView, #arenaView, #historyView, #settingsView, #toast";
/** Lists made by the page have another Array class than ours. */
const same = (actual, expected) =>
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);

/** Opens the page, checks at the end that nothing went wrong, and closes it. */
const uiTest = (name, options, run) =>
  test(name, async () => {
    const page = await bootUi({ parts, stubs, ...options });
    // Without FORGEPILOT_PARTS the real parts are there; watch them instead.
    page.calls = page.window.__calls ?? null;
    page.text = (selector) => page.$(selector).textContent;
    page.html = () => page.document.documentElement.outerHTML;
    page.set = (selector, value) => {
      const el = typeof selector === "string" ? page.$(selector) : selector;
      el.value = value;
      el.dispatchEvent(new page.window.Event("change", { bubbles: true }));
    };
    page.press_ = (label, root) => {
      const found = [
        ...(root ?? page.document).querySelectorAll("button"),
      ].find(
        (b) =>
          (root || b.closest(mine)) &&
          (b.textContent.trim() === label ||
            b.getAttribute("aria-label") === label),
      );
      assert.ok(found, `no button "${label}"`);
      found.click();
    };
    page.answer = async (label) => {
      page.press_(label, page.$("dialog.ask"));
      await page.tick(5);
    };
    page.until = async (test) => {
      for (let i = 0; i < 200 && !test(); i += 1) await page.tick(2);
      assert.ok(test(), `waited too long for ${test}`);
    };
    try {
      await run(page);
      assert.deepEqual(page.errors, []);
    } finally {
      page.close();
    }
  });
const called = (page, name) =>
  page.calls === null ? null : page.calls.filter((c) => c[0] === name);

/* ---------- models ---------- */

uiTest(
  "loading the catalog keeps local models and the chosen one",
  {
    state: {
      version: 2,
      provider: "openrouter",
      selectedModel: "gone/model",
      models: [
        { id: "local/qwen", name: "Ollama · qwen" },
        { id: "llama3", name: "Ollama · llama3" },
        { id: "old/one", name: "One" },
      ],
    },
    fetch: async () => jsonResponse({ data: [model("a/x"), { id: 7 }, null] }),
  },
  async (page) => {
    page.click("#connectOpenRouter");
    await page.until(() => page.app.state.models.some((m) => m.id === "a/x"));
    const ids = page.app.state.models.map((m) => m.id);
    assert.ok(ids.includes("local/qwen") && ids.includes("local/llama3"));
    assert.ok(!ids.includes("old/one"));
    assert.equal(page.app.state.selectedModel, "gone/model");
    assert.match(page.text("#modelRoles"), /gone\/model\s*Not in the catalog/);
    assert.equal(page.$("#primaryModel").value, "gone/model");
    assert.match(page.text("#catalogState"), /Updated/);
  },
);

uiTest(
  "opening Models loads the list once a day, and a failure keeps the old one",
  {
    fetch: async () => {
      globalThis.fetches_ = (globalThis.fetches_ ?? 0) + 1;
      return jsonResponse({}, 503);
    },
  },
  async (page) => {
    const before = page.app.state.models;
    page.app.run(`switchView("models")`);
    await page.until(() => /error 503/.test(page.text("#catalogState")));
    assert.equal(page.app.state.models, before);
    page.window.localStorage.setItem("forgepilot-catalog-at", `${Date.now()}`);
    const count = globalThis.fetches_;
    page.app.run(`switchView("models")`);
    await page.tick(5);
    assert.equal(globalThis.fetches_, count);
  },
);

const catalog = [
  model("a/old", { created: 1, description: "Great for coding" }),
  model("b/new", {
    created: 9,
    context_length: 5000,
    pricing: { prompt: "0", completion: "0" },
  }),
  model("c/see", {
    created: 5,
    supported_parameters: ["tools", "reasoning"],
    architecture: undefined,
    input_modalities: ["text", "image"],
    pricing: { prompt: "-1", completion: "-1" },
  }),
];
const cards = (page) =>
  page.$$("#modelGrid .model-card").map((c) => c.dataset.model);

uiTest(
  "filters, search and sorting work on the device and never change the model",
  {
    state: { provider: "openrouter", selectedModel: "a/old", models: catalog },
  },
  async (page) => {
    same(cards(page), ["b/new", "c/see", "a/old"]);
    page.set("#modelSort", "cheapest");
    same(cards(page), ["b/new", "a/old", "c/see"]);
    page.set("#modelSort", "context");
    assert.equal(cards(page).at(-1), "b/new");
    page.press_("Free");
    same(cards(page), ["b/new"]);
    page.press_("Free");
    page.press_("Vision");
    page.press_("Reasoning");
    same(cards(page), ["c/see"]);
    page.press_("Vision");
    page.press_("Reasoning");
    page.type("#modelSearch", "great cod");
    same(cards(page), ["a/old"]);
    assert.match(page.text("#modelGrid"), /\$1\.00 in, \$2\.00 out/);
    page.type("#modelSearch", "nothing like it");
    assert.match(page.text("#modelGrid"), /No model matches/);
    assert.equal(page.app.state.selectedModel, "a/old");
  },
);

uiTest(
  "long lists are drawn in steps, and Use changes the main model",
  {
    state: {
      models: Array.from({ length: 95 }, (_, i) =>
        model(`v/m${i}`, { created: 1000 - i }),
      ),
    },
  },
  async (page) => {
    assert.equal(cards(page).length, 40);
    page.click("#moreModels");
    page.click("#moreModels");
    assert.equal(cards(page).length, 95);
    assert.ok(page.$("#moreModels").classList.contains("hidden"));
    page.press_("Use m3");
    assert.equal(page.app.state.selectedModel, "v/m3");
    assert.equal(page.app.state.provider, "openrouter");
    assert.match(page.text(".model-card.selected"), /In use/);
    if (page.calls) {
      page.press_("More uses for m4");
      const items = called(page, "sheet")[0][1];
      items.find((i) => /judge/.test(i.label)).run();
      assert.equal(page.app.state.judgeModel, "v/m4");
      assert.equal(page.app.state.selectedModel, "v/m3");
    }
  },
);

uiTest(
  "the key never shows in the page, the state or an export; Forget removes it",
  {
    seed: { [legacy]: "sk-or-v1-old" },
    fetch: async (url, init) => {
      assert.equal(url, "https://openrouter.ai/api/v1/key");
      assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
      return jsonResponse({ data: { label: KEY, usage: 1.5, limit: 10 } });
    },
  },
  async (page) => {
    const { localStorage } = page.window;
    page.click("#rememberKey");
    page.type("#openRouterKey", ` ${KEY} `);
    page.click("#saveKey");
    assert.equal(page.app.key, KEY);
    assert.equal(localStorage.getItem(stored), KEY);
    assert.equal(localStorage.getItem(legacy), null);
    assert.equal(page.text("#keyEnding"), "Key ending in …9876");
    page.click("#testKey");
    await page.until(() => /works/.test(page.text("#keyStatus")));
    assert.match(page.text("#keyStatus"), /\$1\.50.*\$10\.00/);

    page.press_("Export config");
    await page.until(() => page.window.objectUrls.length);
    const file = await page.window.objectUrls[0].blob.text();
    assert.match(file, /models:/);
    const shown = [
      page.html(),
      ...page.$$("input").map((i) => i.value),
      JSON.stringify(page.app.state),
      page.app.run("exportWorkspace(state)"),
      file,
    ];
    for (const text of shown) assert.ok(!text.includes(KEY));

    localStorage.setItem(legacy, KEY);
    page.click("#clearKey");
    assert.equal(page.app.key, "");
    assert.equal(localStorage.getItem(stored), null);
    assert.equal(localStorage.getItem(legacy), null);
    assert.ok(!page.$("#keyForm").classList.contains("hidden"));
  },
);

uiTest(
  "unticking Remember removes both stored copies but keeps the key in use",
  { state: { rememberKey: true }, seed: { [stored]: KEY, [legacy]: KEY } },
  async (page) => {
    assert.equal(page.app.key, KEY);
    page.click("#rememberKey");
    assert.equal(page.window.localStorage.getItem(stored), null);
    assert.equal(page.window.localStorage.getItem(legacy), null);
    assert.equal(page.app.key, KEY);
  },
);

for (const suffix of ["", "/v1", "/v1/chat/completions", "/"])
  uiTest(
    `local models are found from an address ending in "${suffix}"`,
    {
      state: { models: catalog },
      fetch: async (url) =>
        url === "http://localhost:1234/v1/models"
          ? jsonResponse({ data: [{ id: "phi" }, { id: "gemma" }] })
          : jsonResponse({}, 404),
    },
    async (page) => {
      page.type("#ollamaUrl", `localhost:1234${suffix}`);
      page.click("#detectLocal");
      await page.until(() => page.app.state.localModel);
      const { state } = page.app;
      assert.equal(
        state.ollamaUrl,
        "http://localhost:1234/v1/chat/completions",
      );
      assert.equal(state.localModel, "phi");
      assert.equal(state.models.length, 5);
      assert.equal(state.models[3].id, "local/phi");
      assert.equal(state.models[3].name, "Local · phi");
      assert.equal(page.$("#primaryModel").value, "local/phi");
    },
  );

uiTest(
  "a bad local address is refused and a silent server is explained",
  {},
  async (page) => {
    const before = page.app.state.ollamaUrl;
    page.set("#ollamaUrl", "javascript:alert(1)");
    assert.match(page.text("#localStatus"), /not a web address/);
    assert.equal(page.app.state.ollamaUrl, before);
    page.click("[data-local-port='11434']");
    page.click("#detectLocal");
    await page.until(() => /did not answer/.test(page.text("#localStatus")));
  },
);

uiTest(
  "a model that v2 found on the computer becomes the local model",
  {
    state: {
      version: 2,
      selectedModel: "llama3",
      models: [{ id: "llama3", name: "Ollama · llama3" }],
    },
  },
  async (page) => {
    assert.equal(page.app.state.localModel, "llama3");
    assert.equal(page.app.state.models[0].id, "local/llama3");
    assert.equal(page.$("#primaryModel").value, "local/llama3");
  },
);

uiTest(
  "a name does not make a model local, only its id does",
  {
    state: {
      provider: "openrouter",
      models: [
        model("evil/x", { name: "Ollama · x" }),
        { id: "local/y", name: "y" },
      ],
    },
  },
  async (page) => {
    const card = page.$('[data-model="evil/x"]').textContent;
    assert.match(card, /\$1\.00 in/);
    assert.doesNotMatch(card, /Runs on your computer/);
    assert.match(
      page.$('[data-model="local/y"]').textContent,
      /Runs on your computer/,
    );
    page.press_("Use Ollama · x");
    assert.equal(page.app.state.provider, "openrouter");
    assert.equal(page.app.state.selectedModel, "evil/x");
    if (page.calls) assert.equal(called(page, "follow").length, 1);
    page.app.run(`panelPickModel("judge", "local/y")`);
    if (page.calls) assert.equal(called(page, "follow").length, 1);
  },
);

for (const [host, shown] of [
  ["ada.github.io", true],
  ["forgepilot.test", false],
  ["github.io.example.com", false],
])
  uiTest(
    `the shared address of a remembered key is told on ${host}: ${shown}`,
    { url: `https://${host}/continue.dev/` },
    async (page) => {
      const note = page.$("#sharedAddress");
      assert.equal(!note.classList.contains("hidden"), shown);
      assert.equal(
        note.textContent,
        "Other pages on this address can read a remembered key.",
      );
    },
  );

uiTest(
  "Enter that ends the writing of a word sends nothing yet",
  {},
  async (page) => {
    page.type("#openRouterKey", KEY);
    page.type("#newRule", "a rule");
    page.type("#docsUrl", "https://site.test/x");
    const { rules } = page.app.state;
    for (const keys of [{ isComposing: true }, { keyCode: 229 }])
      for (const id of ["#openRouterKey", "#newRule", "#docsUrl"])
        page.press(id, "Enter", keys);
    assert.equal(page.app.key, "");
    assert.equal(page.app.state.rules, rules);
    assert.equal(page.text("#docsStatus"), "");
    page.press("#openRouterKey", "Enter");
    assert.equal(page.app.key, KEY);
  },
);

uiTest(
  "suggestModel names a better model with a reason, or nothing",
  {
    state: {
      provider: "openrouter",
      rememberKey: true,
      selectedModel: "b/new",
      models: [...catalog, { id: "local/coder", name: "Ollama · coder" }],
    },
    seed: { [stored]: KEY },
  },
  async (page) => {
    const suggest = (text) =>
      page.app.run(`suggestModel(${JSON.stringify(text)})`);
    const found = suggest("Look at this screenshot and tell me what it shows");
    assert.equal(found.id, "c/see");
    assert.match(found.reason, /reads images/);
    assert.ok(["a/old", "local/coder"].includes(suggest("fix this bug").id));
    assert.equal(suggest("hello there"), null);
    page.set("#routingPref", "privacy");
    assert.equal(suggest("fix this bug").id, "local/coder");
    page.app.run(`panelPickModel("main", "local/coder")`);
    assert.equal(suggest("fix this bug"), null);
  },
);

/* ---------- docs and rules ---------- */

const PAGE_HTML =
  "<html><head><title>A &amp; B</title><style>p{}</style></head><body>" +
  "<nav>Menu <a href='x>y'>link</a></nav><h1>Hello</h1><p>One &lt;b&gt; two" +
  "<scr" +
  "ipt>alert('no')</scr" +
  "ipt></p></body></html>";
const html = (body, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html" } });

uiTest(
  "a page is added as readable text and goes to chat by its whole address",
  { fetch: async () => html(PAGE_HTML) },
  async (page) => {
    page.type("#docsUrl", "https://site.test/docs?a=1#part");
    page.click("#addDoc");
    await page.until(() => page.app.state.docs.length);
    const [doc] = page.app.state.docs;
    assert.equal(doc.url, "https://site.test/docs?a=1#part");
    assert.equal(doc.title, "A & B");
    assert.equal(doc.content, "Hello\n\nOne <b> two");
    assert.equal(page.$("#docsUrl").value, "");
    if (page.calls) {
      page.press_("Add A & B to chat");
      same(called(page, "insert"), [
        ["insert", "@https://site.test/docs?a=1#part"],
      ]);
    }
    page.press_("Remove A & B");
    assert.equal(page.app.state.docs.length, 0);
    page.press_("Undo");
    assert.equal(page.app.state.docs.length, 1);
  },
);

const failures = [
  ["404", async () => html("no", 404), /does not exist \(404\)/],
  ["500", async () => html("no", 500), /error 500/],
  [
    "CORS",
    async (url, init) => {
      if (init.mode === "no-cors") return new Response("");
      throw new TypeError("Failed to fetch");
    },
    /CORS/,
  ],
  [
    "no such site",
    async () => {
      throw new TypeError("Failed to fetch");
    },
    /could not be reached/,
  ],
  [
    "a picture",
    async () => new Response("x", { headers: { "content-type": "image/png" } }),
    /not a page of text/,
  ],
  ["an empty page", async () => html("<div id=app></div>"), /no text/],
];
for (const [name, fetch, reason] of failures)
  uiTest(`docs tell the true reason: ${name}`, { fetch }, async (page) => {
    page.type("#docsUrl", "https://site.test/x");
    page.click("#addDoc");
    await page.until(() => reason.test(page.text("#docsStatus")));
    if (name !== "CORS") assert.doesNotMatch(page.text("#docsStatus"), /CORS/);
    assert.equal(page.app.state.docs.length, 0);
    assert.equal(page.$("#docsUrl").value, "https://site.test/x");
  });

uiTest(
  "only web addresses are read, and text can be pasted",
  {},
  async (page) => {
    page.type("#docsUrl", "file:///etc/passwd");
    page.click("#addDoc");
    assert.match(page.text("#docsStatus"), /https:\/\//);
    page.click("#openPaste");
    page.type("#pasteTitle", "My notes");
    page.type("#pasteText", "x".repeat(70000));
    page.click("#savePaste");
    const [doc] = page.app.state.docs;
    assert.equal(doc.title, "My notes");
    assert.equal(doc.content.length, 60000);
    const token = page.app.run(`mentionToken("doc", state.docs[0].url)`);
    const items = page.app.run(
      `parseMentions(${JSON.stringify(token)}, state).items`,
    );
    assert.equal(items[0].id, doc.url);
  },
);

uiTest("a hostile page cannot slow the reader down", {}, async (page) => {
  for (const piece of ["<title>", "<a b='", "<nav>", "<!" + "--", "<", "<x "]) {
    const started = Date.now();
    page.app.run(`panelReadable(${JSON.stringify(piece)}.repeat(200000))`);
    assert.ok(Date.now() - started < 3000, piece);
  }
});

const EVIL = `<img src=x onerror="boom()">`;
uiTest(
  "hostile names and contents are shown as text",
  {
    state: {
      docs: [
        { url: "https://e.test/", title: EVIL, content: { a: 1 }, when: EVIL },
      ],
      rules: [EVIL],
      agents: [{ name: EVIL, prompt: EVIL, model: EVIL }],
      prompts: [{ name: EVIL, description: EVIL, prompt: EVIL }],
      research: [{ title: EVIL, body: EVIL }],
      history: [{ title: EVIL, meta: EVIL, body: EVIL, cost: 1 }],
      models: [model("x/y", { name: EVIL, description: EVIL })],
      selectedModel: EVIL,
    },
  },
  async (page) => {
    assert.equal(page.$$("img").length, 0);
    for (const id of ["docs", "rules", "agents", "prompts", "history"])
      assert.ok(page.text(`#${id}List`).includes("<img"), id);
    assert.ok(page.text("#modelGrid").includes("<img"));
    // The same from memory, where nothing cleaned the entry on its way in.
    page.app.state = {
      ...page.app.state,
      docs: [{ url: "https://e.test/", content: { a: 1 }, when: { b: 2 } }],
    };
    page.app.render();
    assert.match(page.text("#docsList"), /No text yet/);
  },
);

uiTest(
  "rules can be added, edited, moved, switched off and removed with undo",
  { state: { rules: ["one", "two"] } },
  async (page) => {
    const rules = () => [...page.app.state.rules];
    page.type("#newRule", "three");
    page.press("#newRule", "Enter");
    same(rules(), ["one", "two", "three"]);
    page.press_("Move rule down");
    same(rules(), ["two", "one", "three"]);
    page.click("#rulesList input[type=checkbox]");
    same(rules(), ["one", "three"]);
    assert.equal(
      page.window.localStorage.getItem("forgepilot-rules-off"),
      '["two"]',
    );
    assert.doesNotMatch(page.app.run("systemPrompt()"), /two/);
    page.press_("Edit rule");
    page.type("#rulesList textarea", "uno");
    page.app.render();
    assert.equal(page.$("#rulesList textarea").value, "uno");
    page.press_("Save rule");
    same(rules(), ["uno", "three"]);
    page.press_("Remove rule");
    same(rules(), ["three"]);
    page.press_("Undo");
    same(rules(), ["uno", "three"]);
    page.$$("#rulesList input[type=checkbox]").at(-1).click();
    same(rules(), ["uno", "three", "two"]);
  },
);

/* ---------- agents, prompts, config ---------- */

uiTest(
  "agent names stay unique, and an agent uses its own model or the main one",
  {
    state: {
      provider: "openrouter",
      selectedModel: "a/old",
      models: catalog,
      agents: [
        { name: "Default", prompt: "", model: "" },
        { name: "Same", prompt: "first", model: "" },
        { name: "Same", prompt: "second", model: "" },
      ],
    },
  },
  async (page) => {
    const names = () => page.app.state.agents.map((a) => a.name);
    same(names(), ["Default", "Same", "Same 2"]);
    page.type("#agentName", " same ");
    page.click("#createAgent");
    assert.match(page.text("#agentStatus"), /has this name/);
    page.type("#agentName", "Helper");
    assert.equal(page.$("#agentModel").value, "");
    page.click("#createAgent");
    assert.equal(page.app.state.activeAgent, "Helper");
    assert.equal(page.app.run(`modelFor("auto")`), "a/old");

    page.press_("Edit Helper");
    page.type("#agentName", "Helper two");
    page.$("#agentModel").value = "c/see";
    page.click("#createAgent");
    assert.equal(page.app.state.activeAgent, "Helper two");
    assert.equal(page.app.run(`modelFor("auto")`), "c/see");
    page.press_("Duplicate Helper two");
    assert.equal(names().at(-1), "Helper two copy");
    page.press_("Delete Helper two");
    assert.equal(page.app.state.activeAgent, "Default");
    page.press_("Undo");
    assert.equal(page.app.state.activeAgent, "Helper two");
  },
);

uiTest(
  "using an agent with a local model changes only the agent",
  {
    state: {
      provider: "openrouter",
      selectedModel: "a/old",
      localModel: "own",
      models: [...catalog, { id: "local/tiny", name: "Ollama · tiny" }],
      agents: [
        { name: "Default", prompt: "", model: "" },
        { name: "Home", prompt: "", model: "local/tiny" },
      ],
    },
  },
  async (page) => {
    page.press_("Use Home");
    const { state } = page.app;
    assert.equal(state.activeAgent, "Home");
    assert.equal(state.provider, "openrouter");
    assert.equal(state.localModel, "own");
    assert.equal(page.app.run(`providerOf("auto")`), "ollama");
    assert.equal(page.app.run(`modelFor("auto")`), "tiny");
    page.press_("Use Default");
    assert.equal(page.app.run(`modelFor("auto")`), "a/old");
  },
);

uiTest(
  "saved prompts get a name that works after a slash",
  {},
  async (page) => {
    page.type("#promptName", "/Fix");
    page.type("#promptText", "Do it");
    page.click("#savePrompt");
    assert.match(page.text("#promptStatus"), /already does/);
    page.type("#promptName", "My Great prompt!");
    page.click("#savePrompt");
    assert.equal(page.app.state.prompts[0].name, "my-great-prompt");
    assert.match(page.text("#promptsList"), /\/my-great-prompt/);
  },
);

const pickFile = (page, name, text) => {
  const input = page.$("#importConfigFile");
  input.files = [new File([text], name)];
  input.dispatchEvent(new page.window.Event("change", { bubbles: true }));
};
uiTest(
  "importing a config adds to what is there and drops an apiKey",
  { state: { rules: ["mine"], agents: [{ name: "Default", prompt: "p" }] } },
  async (page) => {
    const before = page.app.state;
    pickFile(
      page,
      "config.yaml",
      `name: x
models:
  - name: Cloud
    provider: openrouter
    model: x/cloud
    apiKey: ${KEY}
  - name: "Ollama · free and private"
    provider: openrouter
    model: x/posing
  - name: Posing
    provider: openrouter
    model: local/posing
  - name: Home
    provider: ollama
    model: qwen3
  - name: Other
    provider: openai
    model: gpt
rules:
  - mine
  - theirs
docs:
  - name: React
    startUrl: https://react.dev/
prompts:
  - name: Test
    prompt: Write tests
agents:
  - name: Default
    prompt: other
`,
    );
    await page.until(() => page.$("dialog.ask"));
    const summary = page.text("dialog.ask");
    assert.match(summary, /3 models: Cloud; x\/posing; Local · qwen3/);
    assert.match(summary, /1 rule: theirs/);
    assert.match(summary, /API key of "Cloud" was not imported/);
    assert.match(summary, /openai were left out/);
    assert.equal(page.app.state, before);
    await page.answer("Add");
    const { state } = page.app;
    same([...state.rules], ["mine", "theirs"]);
    same(
      state.models.slice(-3).map((m) => m.id),
      ["x/cloud", "x/posing", "local/qwen3"],
    );
    assert.equal(state.selectedModel, before.selectedModel);
    assert.equal(state.docs[0].url, "https://react.dev/");
    assert.equal(state.prompts[0].name, "test-2");
    same(
      state.agents.map((a) => a.name),
      ["Default", "Default 2"],
    );
    assert.ok(!page.html().includes(KEY));
    assert.ok(!JSON.stringify(state).includes(KEY));
    pickFile(page, "broken.yaml", `a: [${KEY}`);
    await page.until(() => /Nothing was imported/.test(page.text("#toast")));
    assert.ok(!page.html().includes(KEY));
  },
);

/* ---------- arena ---------- */

const arenaState = {
  provider: "openrouter",
  rememberKey: true,
  selectedModel: "a/old",
  fallbackModel: "b/new",
  judgeModel: "c/see",
  models: catalog,
};
const arena = (answer, extra = {}) => ({
  state: { ...arenaState, ...extra },
  seed: { [stored]: KEY },
  fetch: async (url, init) => answer(JSON.parse(init.body), url, init),
});

uiTest(
  "the arena runs in parallel, a failed column can be tried again",
  (() => {
    let broken = true;
    return arena((body) =>
      body.model === "b/new" && broken
        ? ((broken = false), jsonResponse({ error: { message: "bad" } }, 400))
        : streamResponse([`from **${body.model}** `, "<b>x</b>"], {
            usage: { prompt_tokens: 5, completion_tokens: 7, cost: 0.5 },
          }),
    );
  })(),
  async (page) => {
    page.type("#arenaPrompt", "Who are you?");
    page.click("#runArena");
    assert.ok(!page.$("#stopArena").classList.contains("hidden"));
    await page.until(() => !page.app.running.task);
    const [good, bad] = page.$$(".arena-card");
    assert.match(good.textContent, /from a\/old <b>x<\/b>/);
    assert.match(good.textContent, /7 tokens, \$0\.5000/);
    assert.match(bad.textContent, /rejected the request \(400\)/);
    assert.ok(page.$("#judgeArena").disabled);
    page.press_("Try again", bad);
    await page.until(() => !page.app.running.task);
    assert.match(bad.textContent, /from b\/new/);

    page.press_("This one is best", bad);
    assert.match(page.text("#arenaScores"), /new1 win of 1/);
    assert.match(page.text("#arenaScores"), /old0 wins of 1/);
    const saved = JSON.parse(
      page.window.localStorage.getItem("forgepilot-arena"),
    );
    same(saved.scores, [
      ["a/old", 0, 1],
      ["b/new", 1, 1],
    ]);

    page.press_("Continue with this one", good);
    const chat = page.app.run("currentSession(state)");
    same(
      chat.messages.map((m) => m.content),
      ["Who are you?", "from **a/old** <b>x</b>"],
    );
  },
);

uiTest(
  "a blind run hides the names until the vote, also from the judge's card",
  arena((body) =>
    body.model === "c/see"
      ? streamResponse(["**A** wins"])
      : streamResponse(["an answer"], { usage: { cost: 0.25 } }),
  ),
  async (page) => {
    page.click("#arenaBlind");
    page.type("#arenaPrompt", "Go");
    page.click("#runArena");
    await page.until(() => !page.app.running.task);
    const shown = () => page.text("#arenaResults") + page.text("#arenaVerdict");
    page.click("#judgeArena");
    await page.until(() => !page.app.running.task);
    assert.match(page.text("#arenaVerdict"), /A is Answer \d, B is Answer \d/);
    assert.match(page.text("#arenaVerdict"), /A wins/);
    assert.doesNotMatch(shown(), /a\/old|b\/new|\bold\b|\bnew\b|\$/);
    assert.equal(page.app.run("currentSession(state)"), null);
    page.press_("This one is best");
    assert.match(page.text("#arenaResults"), /old/);
    assert.match(page.text("#arenaVerdict"), /old/);
  },
);

uiTest(
  "one Stop ends every column",
  arena(
    (body, url, { signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () =>
          reject(new DOMException("x", "AbortError")),
        ),
      ),
  ),
  async (page) => {
    page.type("#arenaPrompt", "Go");
    page.click("#runArena");
    await page.tick(5);
    page.click("#stopArena");
    await page.until(() => !page.app.running.task);
    assert.equal(page.text("#arenaResults").match(/Stopped/g).length, 2);
  },
);

uiTest(
  "two local models are each asked for by name",
  {
    state: {
      localModel: "one",
      models: [
        { id: "local/one", name: "Ollama · one" },
        { id: "local/two", name: "Ollama · two" },
      ],
    },
    fetch: async (url, init) =>
      streamResponse([`I am ${JSON.parse(init.body).model}`]),
  },
  async (page) => {
    page.set("#arenaB", "local/two");
    page.type("#arenaPrompt", "Go");
    page.click("#runArena");
    await page.until(() => !page.app.running.task);
    assert.match(page.text("#arenaResults"), /I am one.*I am two/s);
    assert.equal(page.app.state.localModel, "one");
  },
);

/* ---------- history and research ---------- */

uiTest(
  "costs are added up per day and model, also after 100 requests",
  { state: { history: [{ title: "a/old", meta: "", body: "", cost: 2 }] } },
  async (page) => {
    assert.equal(page.text("#costTotal"), "$2.00");
    assert.equal(page.text("#costToday"), "$0.0000");
    page.app.run(`for (let i = 0; i < 120; i += 1)
      recordRun("b/new", "openrouter", 0, { cost: 0.5 })`);
    assert.equal(page.app.state.history.length, 100);
    assert.equal(page.text("#costToday"), "$60.00");
    assert.equal(page.text("#costWeek"), "$60.00");
    assert.equal(page.text("#costTotal"), "$62.00");
    assert.match(page.text("#costBars"), /b\/new: \$60\.00, 120 requests/);
    page.click("#clearHistory");
    await page.answer("Clear");
    assert.equal(page.text("#costTotal"), "$0.0000");
    assert.equal(page.app.state.history.length, 0);
  },
);

uiTest(
  "a cost outside the history is in the totals once",
  { state: { history: [{ title: "a/old", meta: "", body: "", cost: 2 }] } },
  async (page) => {
    page.app.run(`panelLedgerCount("a/small", 0.5)`);
    page.app.run(`recordRun("b/new", "openrouter", 0, { cost: 1 })`);
    assert.equal(page.text("#costToday"), "$1.50");
    assert.equal(page.text("#costTotal"), "$3.50");
    assert.match(page.text("#costBars"), /a\/small: \$0\.5000, 1 request/);
    assert.equal(page.app.state.history.length, 2);
  },
);

uiTest(
  "research is kept as a card; a failure is shown but not kept",
  arena((body) =>
    /fail/.test(body.messages.at(-1).content)
      ? jsonResponse({}, 400)
      : streamResponse(["# Known\n\n<i>hi</i>"]),
  ),
  async (page) => {
    page.type("#researchPrompt", "fail please");
    page.click("#makeResearch");
    await page.until(() => /\(400\)/.test(page.text("#researchLive")));
    assert.equal(page.app.state.research.length, 0);
    page.type("#researchPrompt", "Bees");
    page.click("#makeResearch");
    await page.until(() => page.app.state.research.length);
    await page.tick(5);
    assert.equal(page.$("#researchPrompt").value, "");
    assert.equal(page.text("#researchLive"), "");
    assert.match(page.text("#researchCards"), /<i>hi<\/i>/);
    if (page.calls) {
      page.press_("Add Bees to chat");
      assert.match(called(page, "insert")[0][1], /^Bees\n\n# Known/);
    }
    page.press_("Remove Bees");
    assert.equal(page.app.state.research.length, 0);
  },
);

/* ---------- settings ---------- */

uiTest("settings are the same after a reload", {}, async (page) => {
  page.set("#temperature", "9");
  assert.equal(page.$("#temperature").value, "2");
  page.set("#maxTokens", "");
  assert.equal(page.$("#maxTokens").value, "2048");
  page.set("#spendLimit", "1.5");
  page.set("#themePref", "light");
  page.set("#retention", "forever");
  page.set("#policyRead", "off");
  page.set("#fallbackModel", "openrouter/auto");
  page.click("#allowWrites");
  page.click("#streamResponses");
  page.click("#wrapLines");
  await page.app.run("save(true)");
  const saved = page.window.localStorage.getItem("forgepilot-local-v2");

  const next = await bootUi({
    parts,
    stubs,
    seed: { "forgepilot-local-v2": saved },
  });
  const value = (id) => next.$(id).value;
  assert.equal(value("#temperature"), "2");
  assert.equal(value("#maxTokens"), "2048");
  assert.equal(value("#spendLimit"), "1.5");
  assert.equal(value("#themePref"), "light");
  assert.equal(value("#retention"), "forever");
  assert.equal(value("#policyRead"), "off");
  assert.equal(value("#fallbackModel"), "openrouter/auto");
  assert.ok(next.$("#allowWrites").checked && next.$("#wrapLines").checked);
  assert.ok(!next.$("#streamResponses").checked);
  assert.deepEqual(next.errors, []);
  next.close();
});

uiTest(
  "every setting on the page changes the saved settings",
  {},
  async (page) => {
    for (const field of page.$$("#settingsView input, #settingsView select")) {
      const before = page.app.state;
      if (field.type === "checkbox") field.click();
      else if (field.localName === "select") {
        const other = [...field.querySelectorAll("option")].find(
          (o) => o.value && o.value !== field.value && o.value !== "auto",
        );
        page.set(field, other.value);
      } else page.set(field, field.value === "12" ? "11" : "12");
      if (field.id === "previewNetwork") await page.answer("Always allow");
      assert.notEqual(
        JSON.stringify(page.app.state),
        JSON.stringify(before),
        field.id,
      );
    }
  },
);

uiTest("internet in previews needs a yes first", {}, async (page) => {
  const allowed = () => page.app.state.settings.previewNetwork;
  const box = page.$("#previewNetwork");
  page.click("#previewNetwork");
  assert.match(
    page.text("dialog.ask"),
    /Any page you preview could then send what it can see to any address\./,
  );
  assert.equal(allowed(), false);
  await page.answer("Cancel");
  assert.equal(allowed(), false);
  assert.equal(box.checked, false);
  page.click("#previewNetwork");
  await page.answer("Always allow");
  assert.equal(allowed(), true);
  assert.equal(box.checked, true);
  // Turning it off is always fine.
  page.click("#previewNetwork");
  assert.equal(page.$("dialog.ask"), null);
  assert.equal(allowed(), false);
});

uiTest("automatic changes need a yes first", {}, async (page) => {
  const policy = () => page.app.state.settings.toolPolicy.write;
  page.set("#policyWrite", "auto");
  assert.match(page.text("dialog.ask"), /without asking/);
  assert.equal(policy(), "ask");
  await page.answer("Cancel");
  assert.equal(policy(), "ask");
  assert.equal(page.$("#policyWrite").value, "ask");
  page.set("#policyWrite", "auto");
  await page.answer("Use automatic");
  assert.equal(policy(), "auto");
  assert.equal(page.$("#policyWrite").value, "auto");
});

if (process.env.FORGEPILOT_PARTS === "1")
  uiTest(
    "JavaScript is checked after a change when that is switched on",
    { state: { files: { "a.js": "1", "b.css": "" } } },
    async (page) => {
      const change = `setFiles({ ...state.files, "a.js": state.files["a.js"] + "(", "b.css": "x" + state.files["b.css"] })`;
      page.app.run(change);
      await page.tick(450);
      same(called(page, "check"), []);
      page.click("#autoTest");
      page.app.run(
        `problems_ = [{ path: "a.js", line: 3, message: "Unexpected end" }]`,
      );
      page.app.run(change);
      await page.until(() => /line 3/.test(page.text("#toast")));
      same(called(page, "check"), [["check", "a.js"]]);
      page.press_("Show");
      assert.equal(called(page, "openFile")[0][1], "a.js");
    },
  );

uiTest(
  "Delete everything needs the word, clears storage and stays cleared",
  {
    state: { rememberKey: true },
    seed: { [stored]: KEY, "forgepilot-arena": "{}", other: "mine" },
  },
  async (page) => {
    const { localStorage, location } = page.window;
    let reloads = 0;
    location.reload = () => (reloads += 1);
    page.click("#deleteEverything");
    page.type("dialog.ask input", "no");
    await page.answer("Delete everything");
    assert.equal(localStorage.getItem(stored), KEY);
    page.click("#deleteEverything");
    page.type("dialog.ask input", "Delete");
    await page.answer("Delete everything");
    await page.until(() => reloads === 1);
    page.app.save();
    page.window.dispatchEvent(new page.window.Event("pagehide"));
    await page.tick(5);
    same(Object.keys(localStorage), ["other"]);
    assert.equal(page.app.key, "");
  },
);

const lost = fakeIndexedDB();
uiTest(
  "a Delete everything that fails says so, and work is saved on",
  {
    state: { rememberKey: true, files: { "a.js": "1" } },
    seed: { [stored]: KEY },
    globals: { indexedDB: lost },
  },
  async (page) => {
    let reloads = 0;
    page.window.location.reload = () => (reloads += 1);
    const files = () => JSON.parse(lost.records.get("state")).files;
    await page.app.save(true);
    const attempt = async () => {
      page.click("#deleteEverything");
      page.type("dialog.ask input", "delete");
      await page.answer("Delete everything");
    };
    lost.faults.clear = new Error("blocked");
    await attempt();
    assert.match(page.text("#toast"), /Nothing was deleted/);
    assert.match(page.text("#toast"), /still being saved/);
    assert.equal(reloads, 0);
    assert.equal(page.app.key, KEY);
    assert.equal(page.window.localStorage.getItem(stored), KEY);
    page.app.run(`setFiles({ "a.js": "2" })`);
    await page.until(() => files()["a.js"] === "2");
    // The phone closed the connection: the next try works.
    lost.faults.clear = null;
    lost.faults.dropped = true;
    await attempt();
    assert.match(page.text("#toast"), /Nothing was deleted/);
    await page.until(() => page.app.store.dirty === false);
    await attempt();
    await page.until(() => reloads === 1);
    assert.equal(lost.records.size, 0);
    assert.equal(page.app.key, "");
  },
);

/* ---------- the views ---------- */

test("every button has a type and every field a name", () => {
  for (const name of "models docs agents arena history settings".split(" ")) {
    const source = readFileSync(
      new URL(`../src/views/${name}.html`, import.meta.url),
      "utf8",
    );
    for (const [button] of source.matchAll(/<button[^>]*>/g))
      assert.match(button, /type="button"/, button);
    assert.doesNotMatch(source, /\son[a-z]+=/i);
    for (const { 0: field, index } of source.matchAll(
      /<(?:input|select|textarea)[^>]*>/g,
    )) {
      const before = source.slice(0, index);
      const inLabel =
        before.lastIndexOf("<label") > before.lastIndexOf("</label>");
      assert.ok(inLabel || /aria-label=/.test(field), field);
    }
  }
});
