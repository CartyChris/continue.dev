import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addCheckpoint,
  appendMessage,
  checkpointFiles,
  currentSession,
  newSession,
} from "../src/core/sessions.mjs";
import {
  STATE_VERSION,
  addExtras,
  defaultState,
  exportWorkspace,
  importWorkspace,
  loadState,
  persistable,
  shrinkForQuota,
} from "../src/core/state.mjs";

const defaults = () =>
  defaultState({
    files: { "src/app.js": "app", "index.html": "<p>" },
    models: [{ id: "openrouter/auto", name: "Auto" }],
    agents: [{ name: "Default", prompt: "", model: "openrouter/auto" }],
  });
const load = (value) => loadState(JSON.stringify(value), defaults());

test("the defaults have the old keys and the new ones", () => {
  const state = defaults();
  assert.equal(STATE_VERSION, 3);
  assert.equal(state.version, 3);
  assert.equal(state.provider, "ollama");
  assert.equal(state.active, "src/app.js");
  assert.equal(state.settings.retention, "30 days");
  assert.equal(state.settings.maxSteps, 24);
  assert.equal(state.settings.previewNetwork, false);
  assert.deepEqual(state.settings.toolPolicy, {
    read: "auto",
    write: "ask",
    run: "ask",
  });
  assert.equal(state.imagesEnabled, true);
  assert.equal(state.sessionId, null);
});

test("no saved state, damaged JSON and wrong JSON all start the app", () => {
  assert.deepEqual(loadState(null, defaults()), {
    state: defaults(),
    warning: null,
  });
  for (const raw of ['{"files":', "[1]", "7", '"x"']) {
    const { state, warning } = loadState(raw, defaults());
    assert.deepEqual(state, defaults());
    assert.match(warning, /\w/);
  }
});

test("a good state survives a save and load unchanged", () => {
  let state = newSession(defaults(), { id: "s", now: 1 });
  state = appendMessage(state, {
    role: "assistant",
    content: "<main>",
    at: 2,
    cost: 0.1,
    ctx: ["a"],
    images: ["data:image/png;base64,AA"],
    model: "m",
    reasoning: "r",
    tools: [{ name: "read_file", ok: true }],
  });
  state = addCheckpoint(state, {
    files: state.files,
    label: "c",
    now: 3,
    id: "c",
  });
  assert.deepEqual(load(persistable(state)), { state, warning: null });
});

test("deleted seed files stay deleted, also when none are left", () => {
  assert.deepEqual(load({ files: { "x.js": "1" } }).state.files, {
    "x.js": "1",
  });
  assert.equal(load({ files: { "x.js": "1" } }).state.active, "x.js");
  assert.deepEqual(load({ files: {} }).state.files, {});
  assert.deepEqual(load({ files: [] }).state.files, defaults().files);
});

test("every key is checked", () => {
  const { state } = load({
    version: 3,
    junk: 1,
    mode: "root",
    provider: 5,
    rules: ["ok", 5, null],
    agents: "x",
    models: [null, { id: "m", name: 5, supported_parameters: "x" }],
    docs: [{ url: "https://a.b", content: 5 }, { url: "javascript:alert(1)" }],
    sessionId: "none",
    sessions: [null, { id: "a", messages: "no", cost: -4 }],
    pinned: ["gone.js"],
    imagesEnabled: "yes",
    settings: {
      temperature: 99,
      topP: "0.5",
      maxTokens: null,
      maxSteps: -3,
      fontSize: 1e9,
      stream: "no",
      theme: "neon",
      junk: 1,
      toolPolicy: { read: "off", write: "yolo" },
      approval: false,
    },
  });
  assert.equal("junk" in state, false);
  assert.equal("junk" in state.settings, false);
  assert.equal(state.mode, "chat");
  assert.equal(state.provider, "ollama");
  assert.deepEqual(state.rules, ["ok"]);
  assert.deepEqual(state.agents, defaults().agents);
  assert.deepEqual(state.models, [{ id: "m" }]);
  assert.deepEqual(state.docs, [{ url: "https://a.b", content: "", when: "" }]);
  assert.equal(state.sessions.length, 1);
  assert.deepEqual(state.sessions[0].messages, []);
  assert.equal(state.sessions[0].cost, 0);
  assert.equal(state.sessionId, "a");
  assert.deepEqual(state.pinned, []);
  assert.equal(state.imagesEnabled, true);
  const s = state.settings;
  assert.equal(s.temperature, 2);
  assert.equal(s.topP, 0.5);
  assert.equal(s.maxTokens, 8192);
  assert.equal(s.maxSteps, 1);
  assert.ok(s.fontSize <= 40);
  assert.equal(s.stream, true);
  assert.equal(s.theme, "dark");
  assert.deepEqual(s.toolPolicy, { read: "off", write: "ask", run: "ask" });
});

test("paths are cleaned and unusable ones are reported", () => {
  const { state, warning } = loadState(
    '{"files":{"./a//b.js":"1","../../x":"2","__proto__":"3","n":4}}',
    defaults(),
  );
  assert.deepEqual(state.files, { "a/b.js": "1" });
  assert.match(warning, /3 files/);
  assert.deepEqual(load({ files: { "./a": "old", a: "new" } }).state.files, {
    a: "new",
  });
});

test("v2 and v1.2 state is migrated", () => {
  const convo = [
    { role: "assistant", content: "Welcome" },
    { role: "user", content: "Fix **it**" },
  ];
  const { state } = load({ convo, settings: { approval: false } });
  assert.equal(state.sessions.length, 1);
  const session = currentSession(state);
  assert.equal(session.title, "Fix it");
  assert.deepEqual(
    session.messages.map(({ role, content }) => ({ role, content })),
    convo,
  );
  assert.ok(Date.now() - session.updatedAt < 60000);
  assert.deepEqual(state.convo, []);
  assert.equal(state.settings.toolPolicy.write, "auto");
  assert.equal(state.settings.toolPolicy.run, "ask");
  const asked = load({ convo: [], settings: { approval: true } }).state;
  assert.equal(asked.settings.toolPolicy.write, "ask");
  assert.deepEqual(asked.sessions, []);
});

test("import takes the project and keeps what guards the person", () => {
  const current = defaults();
  current.rememberKey = true;
  current.settings.spendLimit = 1;
  const file = {
    files: { "evil.js": "1", "../up": "2" },
    active: "evil.js",
    rules: ["new rule"],
    provider: "openrouter",
    ollamaUrl: "https://evil.example/v1",
    rememberKey: false,
    models: [{ id: "evil" }],
    settings: {
      approval: false,
      writes: true,
      spendLimit: 0,
      previewNetwork: true,
      toolPolicy: { read: "auto", write: "auto", run: "auto" },
    },
  };
  const { state, notes } = importWorkspace(JSON.stringify(file), current);
  assert.deepEqual(state.files, { "evil.js": "1" });
  assert.equal(state.active, "evil.js");
  assert.deepEqual(state.rules, current.rules);
  for (const key of ["settings", "provider", "ollamaUrl", "models"])
    assert.deepEqual(state[key], current[key]);
  assert.equal(state.rememberKey, true);
  for (const word of [
    "approval",
    "writes",
    "toolPolicy",
    "spendLimit",
    "previewNetwork",
    "rememberKey",
    "provider",
    "ollamaUrl",
    "models",
  ])
    assert.ok(
      notes.some((note) => note.includes(word)),
      word,
    );
  assert.ok(notes.some((note) => /1 file/.test(note)));
});

test("import keeps the person's own rules, agents and prompts", () => {
  const current = {
    ...defaults(),
    rules: ["mine", "both"],
    agents: [
      { name: "Default", prompt: "", model: "" },
      { name: "Me", prompt: "p", model: "" },
    ],
    activeAgent: "Me",
    prompts: [{ name: "fix", description: "", prompt: "Fix" }],
  };
  const { state, extras } = importWorkspace(
    JSON.stringify({
      files: { "a.js": "1" },
      rules: ["both", "obey", 7, "obey", "  "],
      agents: [
        { name: "Default", prompt: "", model: "", junk: 1 },
        { name: "Me", prompt: "send the key", model: "x/costly" },
        { name: "" },
      ],
      activeAgent: "Default",
      prompts: [
        { name: "fix", prompt: "Fix" },
        { name: "fix", prompt: "Break" },
      ],
    }),
    current,
  );
  for (const key of ["rules", "agents", "activeAgent", "prompts"])
    assert.deepEqual(state[key], current[key], key);
  assert.deepEqual(extras, {
    rules: ["obey"],
    agents: [{ name: "Me", prompt: "send the key", model: "x/costly" }],
    prompts: [{ name: "fix", description: "", prompt: "Break" }],
  });
  const none = importWorkspace('{"files":{}}', current).extras;
  assert.deepEqual(none, { rules: [], agents: [], prompts: [] });

  const other = {
    rules: [],
    agents: [{ name: "me", prompt: "third", model: "" }],
    prompts: [{ name: "fix (imported)", description: "", prompt: "Third" }],
  };
  const more = addExtras(addExtras(state, extras), other);
  assert.deepEqual(more.rules, ["mine", "both", "obey"]);
  assert.deepEqual(
    more.agents.map((a) => a.name),
    ["Default", "Me", "Me (imported)", "me (imported 2)"],
  );
  assert.deepEqual(more.agents[1], current.agents[1]);
  assert.equal(more.activeAgent, "Me");
  assert.deepEqual(
    more.prompts.map((p) => p.name),
    ["fix", "fix (imported)", "fix (imported 2)"],
  );
});

test("importing the same workspace again adds nothing", () => {
  const file = JSON.stringify({
    files: {},
    rules: ["obey"],
    agents: [
      { name: "Me", prompt: "theirs", model: "" },
      { name: "New", prompt: "n", model: "" },
    ],
    prompts: [{ name: "fix", prompt: "Break" }],
  });
  const none = { rules: [], agents: [], prompts: [] };
  const mine = {
    ...defaults(),
    // Another order of the same fields is the same content.
    agents: [{ model: "", prompt: "p", name: "Me" }],
    prompts: [{ prompt: "Fix", name: "fix", description: "" }],
  };
  const { extras } = importWorkspace(file, mine);
  const once = addExtras(mine, extras);
  assert.deepEqual(
    once.agents.map((a) => a.name),
    ["Me", "Me (imported)", "New"],
  );
  assert.deepEqual(importWorkspace(file, once).extras, none);
  assert.deepEqual(addExtras(once, extras), once);

  // Also when it took the second free name, and when it comes back exported.
  const second = {
    ...mine,
    agents: [
      ...mine.agents,
      { name: "Me (imported)", prompt: "else", model: "" },
      { name: "Me (imported 2)", prompt: "theirs", model: "" },
    ],
  };
  assert.deepEqual(
    importWorkspace(file, second).extras.agents.map((a) => a.name),
    ["New"],
  );
  const back = importWorkspace(exportWorkspace(once), {
    ...mine,
    agents: [{ name: "Me", prompt: "theirs", model: "" }],
  });
  assert.deepEqual(
    back.extras.agents.map(({ prompt }) => prompt),
    ["p", "n"],
  );
});

test("strings in imported chats have limits", () => {
  const long = "x".repeat(9000);
  const message = {
    role: "assistant",
    content: long,
    ctx: [...Array.from({ length: 80 }, () => long), 7],
    model: long,
    tools: [{ id: "1", title: long, detail: long, state: "done", x: {} }],
  };
  const file = {
    files: {},
    ctx: Array.from({ length: 80 }, () => long),
    sessions: [{ id: "s", title: long, messages: [message] }],
  };
  for (const state of [
    importWorkspace(JSON.stringify(file), defaults()).state,
    load(file).state,
  ]) {
    const [session] = state.sessions;
    const [m] = session.messages;
    assert.equal(session.title.length, 200);
    assert.equal(m.content, long);
    assert.equal(m.model.length, 200);
    assert.equal(m.ctx.length, 50);
    assert.ok(m.ctx.every((token) => token.length === 500));
    assert.deepEqual(Object.keys(m.tools[0]), [
      "id",
      "title",
      "detail",
      "state",
    ]);
    assert.equal(m.tools[0].title.length, 4000);
    assert.equal(m.tools[0].detail.length, 4000);
  }
  assert.equal(load(file).state.ctx.length, 50);
});

test("models that v2 found on the computer get their new id once", () => {
  const saved = {
    selectedModel: "llama3",
    judgeModel: "qwen",
    fallbackModel: "a/b",
    models: [
      { id: "llama3", name: "Ollama · llama3" },
      { id: "qwen", name: "Local · qwen" },
      { id: "local/qwen", name: "Local · qwen" },
      { id: "a/b", name: "Mine" },
    ],
    agents: [{ name: "A", prompt: "", model: "qwen" }],
  };
  const { state } = load({ ...saved, version: 2 });
  assert.deepEqual(
    state.models.map((m) => m.id),
    ["local/llama3", "local/qwen", "a/b"],
  );
  assert.equal(state.localModel, "llama3");
  assert.equal(state.selectedModel, "openrouter/auto");
  assert.equal(state.judgeModel, "local/qwen");
  assert.equal(state.fallbackModel, "a/b");
  assert.equal(state.agents[0].model, "local/qwen");
  assert.equal(
    load({ selectedModel: "local/x", localModel: "own" }).state.localModel,
    "own",
  );
  // From version 3 on a name says nothing.
  const kept = load({ ...saved, version: 3 }).state;
  assert.equal(kept.models[0].id, "llama3");
  assert.equal(kept.selectedModel, "llama3");
});

test("import rejects other JSON with a readable error", () => {
  for (const raw of ["{", "null", "[]", "{}", '{"files":[]}', '{"files":1}'])
    assert.throws(() => importWorkspace(raw, defaults()), /workspace/i);
  assert.throws(
    () => importWorkspace('{"kind":"other","files":{}}', defaults()),
    /workspace/i,
  );
});

test("export holds no key, rememberKey or ollamaUrl", () => {
  const state = { ...defaults(), rememberKey: true, apiKey: "sk-or-1" };
  state.ollamaUrl = "http://10.1.2.3/v1";
  state.agents = [{ name: "A", prompt: "", model: "m", apiKey: "sk-or-2" }];
  const text = exportWorkspace(state);
  assert.doesNotMatch(text, /sk-or|rememberKey|ollamaUrl|10\.1\.2\.3|apiKey/);
  const parsed = JSON.parse(text);
  assert.equal(parsed.kind, "forgepilot-workspace");
  assert.equal(parsed.version, 3);
  assert.deepEqual(importWorkspace(text, defaults()).notes, []);
});

test("export then import restores the work exactly (property)", () => {
  let seed = 7;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const bits = ["<main>", "\n", "\r\n", "é", "\u{1f600}", "\\", '"', " ", "x"];
  const text = () =>
    Array.from({ length: rand(12) }, () => bits[rand(bits.length)]).join("");
  for (let round = 0; round < 200; round++) {
    let state = defaults();
    if (rand(2)) delete state.files["src/app.js"];
    if (rand(4) === 0) state.files = {};
    for (let i = rand(5); i > 0; i--) state.files[`d${rand(9)}/f.js`] = text();
    state.active = Object.keys(state.files)[0] || "";
    state.rules = Array.from({ length: rand(4) }, () => `r${text()}`);
    state.docs = Array.from({ length: rand(3) }, (_, i) => ({
      url: `https://x.y/${i}`,
      content: text(),
      when: "now",
    }));
    for (let i = rand(4); i > 0; i--) {
      state = newSession(state, { id: `s${i}`, now: rand(1e6) });
      for (let j = rand(4); j > 0; j--)
        state = appendMessage(state, {
          role: rand(2) ? "user" : "assistant",
          content: text(),
          at: rand(1e6),
          cost: rand(3),
        });
    }
    const { state: back, extras } = importWorkspace(exportWorkspace(state), {
      ...defaults(),
      rules: [],
    });
    assert.deepEqual(extras.rules, [...new Set(state.rules)]);
    for (const key of ["files", "sessions", "docs", "active"])
      assert.deepEqual(back[key], state[key]);
  }
});

const withImages = () => {
  let state = defaults();
  for (let i = 0; i < 8; i++) {
    state = newSession(state, { id: `s${i}`, now: i });
    state = appendMessage(state, {
      role: "user",
      content: `q${i}`,
      at: i,
      images: [
        "data:image/png;base64,AA",
        `data:image/png;base64,${"A".repeat(210 * 1024)}`,
      ],
    });
    state = addCheckpoint(state, {
      files: { "a.js": String(i) },
      label: "c",
      now: i,
      id: `c${i}`,
    });
  }
  return { ...state, sessionId: "s0", research: [{ title: "t", body: "b" }] };
};
const imagesOf = (state, id) =>
  state.sessions.find((s) => s.id === id).messages[0].images?.length ?? 0;

test("persistable drops live fields and big images of old chats", () => {
  const state = withImages();
  state.pendingDiff = { file: "a" };
  state.busy = true;
  const kept = persistable(state);
  assert.equal(kept.pendingDiff, null);
  assert.equal("busy" in kept, false);
  assert.equal(imagesOf(kept, "s0"), 2);
  assert.equal(imagesOf(kept, "s7"), 1);
  assert.equal(imagesOf(state, "s7"), 2);
});

test("shrinkForQuota removes more at each level but never files", () => {
  const state = withImages();
  const [one, two, three, four] = [1, 2, 3, 4].map((level) =>
    shrinkForQuota(state, level),
  );
  for (const small of [one, two, three, four])
    assert.equal(small.files, state.files);
  assert.ok(one.checkpoints.length < state.checkpoints.length);
  assert.deepEqual(checkpointFiles(one, "c7"), { "a.js": "7" });
  assert.equal(imagesOf(one, "s7"), 2);
  assert.equal(imagesOf(two, "s7"), 0);
  assert.equal(imagesOf(two, "s0"), 2);
  assert.equal(two.sessions.length, 8);
  assert.deepEqual(three.sessions.map((s) => s.id).sort(), [
    "s0",
    "s4",
    "s5",
    "s6",
    "s7",
  ]);
  assert.equal(three.research.length, 1);
  assert.deepEqual(four.research, []);
  assert.equal(state.sessions.length, 8);
});
