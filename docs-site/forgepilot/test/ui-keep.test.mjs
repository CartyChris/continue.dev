// Nothing gets lost: money, earlier answers, half answers and edits made by
// hand. The whole interface runs here, only the model is made up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultState, loadState } from "../src/core/state.mjs";
import {
  bootUi,
  jsonResponse,
  slowAnswer,
  streamResponse,
} from "./helpers/ui.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const storeKey = "forgepilot-local-v2";
const user = (content, more) => ({ role: "user", content, at: 1, ...more });
const answer = (content, more) => ({
  ...{ role: "assistant", content, at: 2 },
  ...more,
});
const say = (...text) => streamResponse(text);
const call = (...toolCalls) => streamResponse([], { toolCalls });
const write = (path, content) => ["write_file", { path, content }];
const badModel = () => jsonResponse({ error: { message: "Bad model" } }, 400);
const cut = (text) =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
const allAuto = { read: "auto", write: "auto", run: "auto" };

/** The page with a paid model: 4 characters of an answer cost one cent. */
async function open(t, { answers = [], messages, settings, seed, ...state }) {
  const requests = [];
  const page = await bootUi({
    seed: { [`${storeKey}-key`]: "sk-or-test", ...seed },
    state: state.saved ?? {
      provider: "openrouter",
      rememberKey: true,
      selectedModel: "a/paid",
      models: [
        {
          id: "a/paid",
          pricing: { prompt: "0", completion: "0.01" },
          supported_parameters: ["tools"],
        },
      ],
      files: { "a.txt": "one\ntwo\n", "keep.txt": "keep\n" },
      active: "a.txt",
      sessions: [{ id: "s1", title: "Work", messages: messages ?? [] }],
      sessionId: "s1",
      ...state,
      settings: {
        writes: true,
        toolPolicy: allAuto,
        fallback: "stop",
        ...settings,
      },
    },
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      const next = answers.shift();
      if (!next) throw new Error("The test has no answer left");
      if (next.respond) return next.respond(init);
      return typeof next === "function" ? next(init) : next;
    },
  });
  t.after(() => {
    page.close();
    assert.deepEqual(page.errors, []);
  });
  const until = async (check, what = check) => {
    for (let i = 0; i < 400; i += 1) {
      const found = check();
      if (found) return found;
      await page.tick(2);
    }
    return assert.fail(`Never happened: ${what}\n${page.shown()}`);
  };
  const press = (text, root) => {
    const found = [...page.$(root).querySelectorAll("button")].filter(
      (button) => button.textContent === text,
    );
    assert.ok(found.length, `no button "${text}" in ${page.shown()}`);
    found.at(-1).click();
  };
  return Object.assign(page, {
    requests,
    until,
    session: () => page.app.state.sessions.find(({ id }) => id === "s1"),
    cost: () => Number(page.session().cost.toFixed(6)),
    texts: () => plain(page.session().messages.map(({ content }) => content)),
    files: () => plain(page.app.state.files),
    shown: () => page.$("#messages").textContent,
    /** What the ledger has for today. */
    today: () => {
      page.app.render("history");
      return page.$("#costToday").textContent;
    },
    idle: async () => {
      await until(() => !page.app.running.task, "idle");
      await page.tick(2);
    },
    start(text, mode = "chat") {
      page.app.run(`chatSetMode(${JSON.stringify(mode)})`);
      page.type("#prompt", text);
      page.click("#sendPrompt");
    },
    async send(text, mode) {
      page.start(text, mode);
      await page.idle();
    },
    act: (name, message = page.$$(".msg").at(-1)) =>
      page.click(message.querySelector(`[data-chat-act="${name}"]`)),
    press: (text) => press(text, "#messages"),
    dialog: () => page.$("dialog"),
    async choose(text) {
      const dialog = await until(() => page.$("dialog"), "a dialog");
      press(text, "dialog");
      await until(() => !dialog.isConnected, "the dialog closes");
      await page.tick(2);
    },
    hide() {
      page.document.visibilityState = "hidden";
      page.document.dispatchEvent(new page.window.Event("visibilitychange"));
    },
    /** What a reload at this moment would find. */
    saved: () => JSON.parse(page.window.localStorage[storeKey]),
    setFile(path, text) {
      page.window.fileArgs = [path, text];
      page.app.run("setFiles(withFile(state.files, ...fileArgs))");
    },
  });
}

/* ---------- 1. money ---------- */
test("a stopped answer is paid once, by its chat and in the totals", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answers: [slow] });
  page.start("Go");
  slow.send("x".repeat(40));
  await page.until(() => /xxxx/.test(page.shown()));
  page.click("#stopBtn");
  await page.idle();
  assert.equal(page.cost(), 0.1);
  assert.equal(page.today(), "$0.1000");
  assert.equal(page.app.state.history.length, 1);
  assert.equal(page.session().messages.at(-1).cost, 0.1);
});

test("a lost, an empty and a refused answer: what they cost", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, {
    answers: [
      slow,
      streamResponse([], { usage: { cost: 0.5 } }),
      badModel(),
      () => Promise.reject(new TypeError("offline")),
    ],
  });
  page.start("One");
  slow.send("y".repeat(80));
  await page.until(() => /yyyy/.test(page.shown()));
  slow.fail();
  await page.idle();
  assert.equal(page.cost(), 0.2);
  await page.send("Two");
  assert.equal(page.cost(), 0.7);
  assert.equal(page.app.state.history.length, 2);
  // These two never reached a model.
  await page.send("Three");
  await page.send("Four");
  assert.equal(page.cost(), 0.7);
  assert.equal(page.today(), "$0.7000");
  assert.equal(page.app.state.history.length, 2);
});

test("the error of a request says what it cost", async (t) => {
  const price = { prompt: "0.5", completion: "0" };
  const slow = slowAnswer();
  const page = await open(t, {
    answers: [
      slow,
      new Response(
        'data: {"choices":[],"usage":{"cost":0.3}}\n\ndata: {"error":{"message":"Broke"}}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
    ],
    models: [{ id: "a/paid", pricing: price }],
  });
  const ask = () =>
    page.app.run(
      'callModel({ messages: [{ role: "user", content: "x".repeat(400) }] }).catch((error) => error)',
    );
  const first = ask();
  await page.until(() => page.requests.length);
  await page.tick(5);
  slow.fail();
  // 400 characters are 100 tokens, and a message takes 4 more.
  assert.equal((await first).cost, 52);
  assert.equal((await first).costEstimated, true);
  const second = await ask();
  assert.equal(second.cost, 0.3);
  assert.ok(!second.costEstimated);
  assert.equal(page.today(), "$52.30");
});

test("the agent pays step by step, and the end adds nothing", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, {
    answers: [
      streamResponse([], {
        toolCalls: [["list_files", {}]],
        usage: { cost: 0.4 },
      }),
      slow,
      streamResponse([], {
        toolCalls: [["list_files", {}]],
        usage: { cost: 1 },
      }),
      streamResponse(["Done"], { usage: { cost: 2 } }),
    ],
  });
  page.start("Work", "agent");
  await page.until(() => page.requests.length === 2);
  assert.equal(page.cost(), 0.4, "the first step is paid at once");
  slow.send("z".repeat(40));
  await page.until(() => /zzzz/.test(page.shown()));
  page.click("#stopBtn");
  await page.idle();
  assert.equal(page.cost(), 0.5, "the stopped step is paid");
  assert.equal(page.session().messages.at(-1).cost, 0.5);
  await page.send("Again", "agent");
  assert.equal(page.cost(), 3.5);
  assert.equal(page.session().messages.at(-1).cost, 3);
  assert.equal(page.today(), "$3.50");
});

test("a file edit and a summary that break off are paid once", async (t) => {
  const [one, two] = [slowAnswer(), slowAnswer()];
  const page = await open(t, {
    answers: [one, two],
    messages: [user("Hello"), answer("Hi")],
  });
  page.start("Shout", "edit");
  one.send("q".repeat(40));
  await page.until(() => /qqqq/.test(page.shown()));
  one.fail();
  await page.idle();
  assert.equal(page.cost(), 0.1);
  page.app.run("chatShorten()");
  await page.until(() => page.requests.length === 2);
  two.send("s".repeat(40));
  await page.tick(5);
  two.fail();
  await page.idle();
  assert.equal(page.cost(), 0.2);
  assert.equal(page.today(), "$0.2000");
});

test("a code suggestion that is dropped is paid too", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, {
    answers: [slow],
    autocompleteModel: "a/paid",
    seed: { "forgepilot-autocomplete": "on" },
  });
  page.app.run('switchView("workspace"); openFile("a.txt")');
  page.type("#editor", "const a = 1;\nconst b = ");
  await page.until(() => page.requests.length);
  slow.send("w".repeat(40));
  await page.tick(5);
  page.type("#editor", "const a = 1;\nconst b = 2");
  await page.until(() => page.cost() === 0.1, "it is paid");
  assert.equal(page.today(), "$0.1000");
});

/* ---------- 2. a changed message ---------- */
const talk = () => [
  user("First"),
  answer("One"),
  user("Second"),
  answer("Two"),
];
const edit = (page, at, text) => {
  page.act("edit", page.$$(".msg.user")[at]);
  page.type("#prompt", text);
  page.click("#sendPrompt");
};

test("a changed message without an answer gives the old ones back", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, {
    answers: [badModel(), slow, say("Better one")],
    messages: talk(),
  });
  edit(page, 0, "First, better");
  await page.idle();
  assert.deepEqual(page.texts(), ["First", "One", "Second", "Two"]);
  assert.match(page.shown(), /Bad model/);

  // Try again sends the changed text, not the old one.
  page.press("Try again");
  await page.until(() => page.requests.length === 2);
  assert.equal(page.requests[1].messages.at(-1).content, "First, better");
  page.click("#stopBtn");
  await page.idle();
  assert.deepEqual(page.texts(), ["First", "One", "Second", "Two"]);
  page.press("Try again");
  await page.idle();
  assert.deepEqual(page.texts(), ["First, better", "Better one"]);
});

test("another model for a changed message gets the changed text", async (t) => {
  const page = await open(t, {
    answers: [badModel(), say("From the other")],
    messages: talk(),
    fallbackModel: "b/other",
    settings: { fallback: "ask" },
  });
  edit(page, 1, "Second, better");
  await page.idle();
  assert.deepEqual(page.texts(), ["First", "One", "Second", "Two"]);
  page.press("Try b/other");
  await page.idle();
  assert.equal(page.requests[1].model, "b/other");
  assert.deepEqual(page.texts(), [
    "First",
    "One",
    "Second, better",
    "From the other",
  ]);
});

test("a fallback that fails as well gives the old messages back", async (t) => {
  const page = await open(t, {
    answers: [badModel(), badModel(), badModel(), badModel()],
    messages: talk(),
    fallbackModel: "b/other",
    settings: { fallback: "auto-fallback" },
  });
  edit(page, 0, "First, better");
  await page.idle();
  assert.equal(page.requests.length, 2);
  assert.deepEqual(page.texts(), ["First", "One", "Second", "Two"]);
  page.act("retry");
  await page.idle();
  assert.deepEqual(page.texts(), ["First", "One", "Second", "Two"]);
});

test("a changed message that got some text keeps it", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answers: [slow], messages: talk() });
  edit(page, 0, "First, better");
  slow.send("Some text");
  await page.until(() => /Some text/.test(page.shown()));
  page.click("#stopBtn");
  await page.idle();
  assert.deepEqual(page.texts(), ["First, better", "Some text"]);
});

/* ---------- 3. room for an answer ---------- */
test("answers may be 8192 tokens long, also where v2 had 2048", () => {
  const defaults = defaultState();
  assert.equal(defaults.settings.maxTokens, 8192);
  const limit = (saved) =>
    loadState(JSON.stringify(saved), defaults).state.settings.maxTokens;
  assert.equal(limit({ version: 2, settings: { maxTokens: 2048 } }), 8192);
  assert.equal(limit({ settings: { maxTokens: "2048" } }), 8192);
  assert.equal(limit({ version: 2, settings: { maxTokens: 1000 } }), 1000);
  assert.equal(limit({ version: 3, settings: { maxTokens: 2048 } }), 2048);
});

test("the catalog keeps how long an answer of a model can be", async (t) => {
  const page = await open(t, {
    answers: [
      jsonResponse({
        data: [
          { id: "a/paid", top_provider: { max_completion_tokens: 1234 } },
          { id: "b/odd", top_provider: { max_completion_tokens: "x" } },
        ],
      }),
      say("Hi"),
    ],
  });
  page.app.run(
    "globalThis.realFetch = fetch; fetch = (url, init) => realFetch(url, { body: '{}', ...init })",
  );
  await page.app.run("loadCatalog()");
  await page.send("Hello");
  assert.equal(page.requests.at(-1).max_tokens, 1234);
});

test("an agent step cut by the limit changes nothing, and can go on", async (t) => {
  const page = await open(t, {
    answers: [
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Writing", tool_calls: [{ index: 0, id: "c", function: { name: "write_file", arguments: '{"path":"a.txt","content":"ha' } }] }, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      ),
      say("Now it is done"),
    ],
    settings: { maxTokens: 500 },
  });
  await page.send("Rewrite it", "agent");
  assert.equal(page.requests.length, 1);
  assert.deepEqual(page.files(), {
    "a.txt": "one\ntwo\n",
    "keep.txt": "keep\n",
  });
  assert.match(page.shown(), /Writing/);
  assert.match(page.shown(), /length limit/);
  page.press("Raise the limit and go on");
  await page.idle();
  assert.equal(page.app.state.settings.maxTokens, 1000);
  assert.equal(page.requests[1].max_tokens, 1000);
  assert.ok(page.requests[1].tools, "it is still the agent");
  assert.match(page.shown(), /Now it is done/);
});

test("no button to raise a limit that is the model's own", async (t) => {
  const page = await open(t, {
    answers: [cut("Half")],
    models: [{ id: "a/paid", top_provider: { max_completion_tokens: 1000 } }],
  });
  await page.send("Go", "agent");
  assert.equal(page.requests[0].max_tokens, 1000);
  assert.match(page.shown(), /cannot write longer answers/);
  assert.doesNotMatch(page.shown(), /Raise the limit/);
});

/* ---------- 4 and 5. code in the chat ---------- */
test("an open code block has no Apply, and says so once it is final", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answers: [slow] });
  page.start("Go");
  slow.send("```txt a.txt\nx\n```\n\n```txt keep.txt\nhalf");
  await page.until(() => page.$$(".msg.ai .code-block").length === 2);
  const labels = (block) =>
    plain(
      [...page.$$(".msg.ai .code-block")[block].querySelectorAll("button")].map(
        (button) => button.textContent,
      ),
    );
  assert.deepEqual(labels(0), ["Copy", "Apply", "Insert"]);
  assert.deepEqual(labels(1), ["Copy"]);
  assert.doesNotMatch(page.shown(), /Not complete/);
  slow.end();
  await page.idle();
  assert.deepEqual(labels(1), ["Copy"]);
  assert.match(page.$$(".code-block")[1].textContent, /Not complete/);
});

test("applying a part of a file asks first", async (t) => {
  const long = Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join("");
  const page = await open(t, {
    files: { "long.txt": long, "short.txt": "a\nb\nc\n" },
    answers: [
      say(
        "```txt long.txt\nline 1\nline 2\n```\n",
        `\`\`\`txt long.txt\n${long.replace("line 3\n", "LINE 3\n")}\`\`\`\n`,
        "```txt short.txt\na\n```\n",
      ),
      say("Here you are"),
    ],
  });
  await page.send("Change it");
  assert.match(page.requests[0].messages[0].content, /COMPLETE new text/);
  const apply = async (block) => {
    page.click(
      page.$$(".code-block")[block].querySelector('[data-code-action="apply"]'),
    );
    await page.tick(5);
  };
  const waiting = () => plain(page.app.state.pendingDiff?.files ?? []);
  await apply(1);
  await apply(2);
  assert.equal(page.dialog(), null, "a whole file, and a short one");
  assert.equal(waiting().length, 2);
  page.app.run("changesDiscard()");

  await apply(0);
  assert.match(page.dialog().textContent, /looks like a part of the file/);
  await page.choose("Cancel");
  assert.equal(waiting().length, 0);
  await apply(0);
  await page.choose("Review anyway");
  assert.equal(waiting()[0].after, "line 1\nline 2\n");
  page.app.run("changesDiscard()");

  await apply(0);
  await page.choose("Ask for the whole file");
  await page.idle();
  assert.equal(waiting().length, 0);
  const asked = page.requests[1].messages.at(-1).content;
  assert.match(asked, /complete new text of long\.txt/i);
  assert.match(asked, /line 12/, "the file goes along");
});

/* ---------- 6. the earlier answer ---------- */
const pair = () => [user("Question"), answer("Earlier answer")];

test("Try again, stopped: the earlier answer, or the new part", async (t) => {
  const [one, two] = [slowAnswer(), slowAnswer()];
  const page = await open(t, { answers: [one, two], messages: pair() });
  page.act("retry");
  one.send("New par");
  await page.until(() => /New par/.test(page.shown()));
  page.hide();
  const { messages } = page.saved().sessions[0];
  assert.match(JSON.stringify(messages), /Earlier answer/);
  page.click("#stopBtn");
  await page.idle();
  assert.deepEqual(page.texts(), ["Question", "Earlier answer"]);
  assert.equal(page.$$(".msg.ai").length, 1);

  page.press("Keep this instead");
  assert.deepEqual(page.texts(), ["Question", "New par"]);
  assert.match(page.$(".msg.ai").textContent, /Stopped/);
  assert.doesNotMatch(page.shown(), /Keep this instead/);

  page.act("retry");
  two.send("Newest");
  await page.until(() => /Newest/.test(page.shown()));
  two.fail();
  await page.idle();
  assert.deepEqual(page.texts(), ["Question", "New par"]);
  page.press("Keep this instead");
  assert.deepEqual(page.texts(), ["Question", "Newest"]);
  assert.equal(page.cost(), 0.04, "7 and 6 characters, paid once");
});

test("a new answer that is finished takes the place of the earlier", async (t) => {
  const page = await open(t, { answers: [say("New")], messages: pair() });
  page.act("retry");
  await page.idle();
  assert.deepEqual(page.texts(), ["Question", "New"]);
  await page.app.save(true);
  assert.doesNotMatch(JSON.stringify(page.saved()), /Earlier answer/);
});

test("an answer is saved every 2 seconds, and shown as interrupted", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answers: [slow] });
  page.app.run(`
    globalThis.waits = [];
    const real = setTimeout;
    setTimeout = (run, ms) => (ms === 2000 ? waits.push(run) : real(run, ms));
  `);
  page.start("Question");
  slow.send("Half an ans");
  await page.until(() => page.window.waits.length, "a save is planned");
  assert.equal(page.window.waits.length, 1);
  page.window.waits[0]();
  await page.app.save(true);
  slow.send("wer and more");
  await page.until(() => page.window.waits.length === 2, "the next save");

  const later = await open(t, { saved: page.saved(), answers: [say("Whole")] });
  assert.deepEqual(later.texts(), ["Question", "Half an ans"]);
  assert.match(later.$(".msg.ai").textContent, /Interrupted/);
  assert.equal(later.app.running.task, null);
  later.act("retry");
  await later.idle();
  assert.deepEqual(later.texts(), ["Question", "Whole"]);
});

test("a reload before any text shows Interrupted as well", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answers: [slow] });
  page.start("Question");
  await page.until(() => page.requests.length);
  page.hide();
  const later = await open(t, { saved: page.saved() });
  assert.match(later.$(".msg.ai.last").textContent, /Interrupted.*Try again/s);
});

test("a reload during Try again gives the earlier answer back", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answers: [slow], messages: pair() });
  page.act("retry");
  slow.send("New par");
  await page.until(() => /New par/.test(page.shown()));
  page.hide();
  const later = await open(t, { saved: page.saved() });
  assert.deepEqual(later.texts(), ["Question", "Earlier answer"]);
  assert.match(later.$(".chat-notice").textContent, /interrupted/i);
  later.press("Keep this instead");
  assert.deepEqual(later.texts(), ["Question", "New par"]);
  assert.match(later.$(".msg.ai").textContent, /Interrupted/);
});

test("a reload during a changed message gives the old ones back", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answers: [slow], messages: talk() });
  edit(page, 0, "First, better");
  await page.until(() => page.requests.length);
  page.hide();
  const later = await open(t, { saved: page.saved(), answers: [say("Yes")] });
  assert.deepEqual(later.texts(), ["First", "One", "Second", "Two"]);
  later.press("Try again");
  await later.idle();
  assert.deepEqual(later.texts(), ["First, better", "Yes"]);
});

test("a reload in the middle of an agent run: what changed, and Undo", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, {
    answers: [call(write("a.txt", "ONE\n"), write("new.txt", "n\n")), slow],
  });
  page.start("Work", "agent");
  await page.until(() => page.requests.length === 2);
  slow.send("Next I");
  await page.app.save(true);
  let later = await open(t, { saved: page.saved() });
  await later.app.save(true);
  later = await open(t, { saved: later.saved() }); // and once more
  assert.match(later.shown(), /Interrupted/);
  assert.match(later.shown(), /Changed 2 files: a\.txt, new\.txt/);
  assert.equal(later.files()["a.txt"], "ONE\n");
  later.press("Undo");
  await later.tick(5);
  assert.deepEqual(later.files(), {
    "a.txt": "one\ntwo\n",
    "keep.txt": "keep\n",
  });
  await later.app.save(true);
  later = await open(t, { saved: later.saved() });
  assert.doesNotMatch(later.shown(), /Changed 2 files/, "nothing to undo");
});

test("hostile saved answers: only known fields, no endless nesting", () => {
  let deep = answer("deep");
  for (let i = 0; i < 300; i += 1)
    deep = answer("deep", { live: true, earlier: [deep] });
  const load = (message) =>
    loadState(
      JSON.stringify({
        version: 3,
        sessions: [{ id: "a", messages: [message] }],
      }),
      defaultState(),
    ).state.sessions[0].messages[0];
  assert.equal(load(deep).earlier[0].earlier, undefined);
  const odd = load(
    answer("x", {
      live: true,
      file: 5,
      earlier: "no",
      run: {
        point: "p",
        files: [["__proto__", "1"], ["a", 2], "b", ["../../x", "3", "4"]],
      },
    }),
  );
  assert.equal(odd.live, undefined);
  assert.equal(odd.file, undefined);
  assert.equal(odd.earlier, undefined);
  assert.deepEqual(odd.run, { point: "p", files: [["__proto__", "1"]] });
  assert.equal(load(answer("x", { run: { files: [] } })).run, undefined);
});

/* ---------- 7. the file of an edit ---------- */
test("Try again and Edit change the file the message was about", async (t) => {
  const block = (text) => say(`\`\`\`\n${text}\n\`\`\``);
  const page = await open(t, {
    answers: [block("1"), block("2"), block("3")],
  });
  const target = () => page.app.state.pendingDiff.files.at(-1);
  await page.send("Shout", "edit");
  assert.equal(target().path, "a.txt");
  await page.app.save(true);

  const later = await open(t, {
    saved: page.saved(),
    answers: [block("2"), block("3")],
  });
  later.app.run('openFile("keep.txt")');
  later.act("retry");
  await later.idle();
  assert.deepEqual(
    plain(later.app.state.pendingDiff.files).map((f) => f.path),
    ["a.txt"],
  );
  edit(later, 0, "Shout more");
  await later.idle();
  assert.match(later.requests[1].messages[1].content, /rewrite is a\.txt/);

  later.app.run('setFiles(withoutFile(state.files, "a.txt"))');
  const before = later.texts();
  later.act("retry");
  await later.idle();
  assert.match(later.$("#toast").textContent, /a\.txt is no longer/);
  edit(later, 0, "Once more");
  await later.idle();
  assert.match(later.$("#toast").textContent, /a\.txt is no longer/);
  assert.equal(later.$("#prompt").value, "Once more", "the text stays");
  assert.equal(later.requests.length, 2);
  assert.deepEqual(later.texts(), before);
});

/* ---------- 8. undo of an agent run ---------- */
const run = (t, ...calls) =>
  open(t, { answers: [call(...calls), say("Done")] }).then(async (page) => {
    await page.send("Work", "agent");
    assert.match(page.shown(), /Done/);
    return page;
  });

test("Undo leaves what the agent did not touch", async (t) => {
  const page = await run(t, write("a.txt", "ONE\n"));
  page.setFile("keep.txt", "mine\n");
  page.setFile("later.txt", "mine too\n");
  page.press("Undo");
  await page.tick(5);
  assert.equal(page.dialog(), null);
  assert.deepEqual(page.files(), {
    "a.txt": "one\ntwo\n",
    "keep.txt": "mine\n",
    "later.txt": "mine too\n",
  });
});

test("Undo asks by name about files changed since", async (t) => {
  const page = await run(
    t,
    write("a.txt", "ONE\n"),
    ["delete_file", { path: "keep.txt" }],
    write("new.txt", "n\n"),
  );
  page.setFile("a.txt", "ONE\nby hand\n");
  const now = page.files();
  page.press("Undo");
  const dialog = await page.until(() => page.dialog());
  assert.match(dialog.textContent, /a\.txt/);
  assert.doesNotMatch(dialog.textContent, /keep\.txt|new\.txt/);
  await page.choose("Cancel");
  assert.deepEqual(page.files(), now);

  page.press("Undo");
  await page.choose("Leave my changes");
  assert.deepEqual(page.files(), {
    "a.txt": "ONE\nby hand\n",
    "keep.txt": "keep\n",
  });
  page.press("Undo");
  await page.choose("Put back");
  assert.deepEqual(page.files(), {
    "a.txt": "one\ntwo\n",
    "keep.txt": "keep\n",
  });
  // How it was before is a restore point.
  page.app.run("undoLastChange()");
  assert.equal(page.files()["a.txt"], "ONE\nby hand\n");
});

test("Undo asks about a file edited by hand between two steps", async (t) => {
  let page = null;
  page = await open(t, {
    answers: [
      call(write("a.txt", "ONE\n")),
      () => {
        page.setFile("keep.txt", "by hand\n");
        return call(write("keep.txt", "agent\n"));
      },
      say("Done"),
    ],
  });
  await page.send("Work", "agent");
  assert.equal(page.files()["keep.txt"], "agent\n");
  page.press("Undo");
  const dialog = await page.until(() => page.dialog(), "a question");
  assert.match(dialog.textContent, /keep\.txt/);
  assert.doesNotMatch(dialog.textContent, /a\.txt/);
  await page.choose("Cancel");
});

/* ---------- 9. a lost connection ---------- */
test("a connection lost in the middle says so and keeps the text", async (t) => {
  for (const mode of ["chat", "agent"]) {
    const slow = slowAnswer();
    const page = await open(t, { answers: [slow] });
    page.start("Go", mode);
    slow.send("The start");
    await page.until(() => /The start/.test(page.shown()));
    slow.fail();
    await page.idle();
    assert.equal(page.texts().at(-1), "The start");
    assert.match(
      page.$(".chat-error").textContent,
      /The connection was lost while the answer arrived\. Try again\./,
    );
  }
});
