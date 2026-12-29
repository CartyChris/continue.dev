import test from "node:test";
import assert from "node:assert/strict";
import { bootUi, streamResponse } from "./helpers/ui.mjs";

// Stands in for the chat and workspace parts. Notices are drawn the way a
// person meets them: a line with a button.
const stubs = `
function chatNotice(id, text, { buttons = [] } = {}) {
  const line = make("div", { class: "notice", text });
  for (const { label, run } of buttons)
    line.append(make("button", { type: "button", text: label, onclick: run }));
  document.querySelector("#messages").append(line);
}
function chatMessages(id, change, { cost }) {
  const sessions = state.sessions.map((s) =>
    s.id === id ? { ...s, cost: s.cost + cost } : s);
  state = { ...state, sessions };
}
function openAssistant() {}
function exportWorkspaceFile() {}
const icon = () => document.createElement("svg");
async function runCode({ path, code }) {
  globalThis.ranCode = { path, code };
  return "log: 42";
}
function wsKeepPreview(from, to, change) { change(); }
async function checkFile(path) { return "No problems in " + path; }
`;
// Without a real browser, the workspace part waits seconds for its sandbox.
const parted = process.env.FORGEPILOT_PARTS === "1";
const plain = (value) => JSON.parse(JSON.stringify(value));
const lines = (count, word = "line") =>
  Array.from({ length: count }, (_, i) => `${word} ${i + 1}\n`).join("");
const call = (...toolCalls) => streamResponse([], { toolCalls });
const say = (...text) => streamResponse(text);
const cutOff = (text) =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
const untilStopped = (init) =>
  new Promise((_, reject) => {
    const stop = () => reject(new DOMException("Stopped", "AbortError"));
    if (init.signal.aborted) stop();
    init.signal.addEventListener("abort", stop);
  });

const pages = [];
test.afterEach(() => pages.splice(0).forEach((page) => page.close()));

/** The page with a scripted model: each answer is a Response or a function. */
async function start({ answers = [], settings, seed, ...state } = {}) {
  const requests = [];
  const page = await bootUi({
    parts: ["30", "32", "34"],
    stubs,
    seed,
    state: {
      provider: "ollama",
      localModel: "tiny",
      files: { "src/app.js": "one\ntwo\nthree\n", "keep.txt": "keep\n" },
      active: "src/app.js",
      sessions: [
        {
          id: "s1",
          title: "Work",
          cost: 0,
          messages: [
            { role: "user", content: "Hello", at: 1 },
            { role: "assistant", content: "Hi there", at: 2 },
            { role: "user", content: "Fix the thing", at: 3 },
          ],
        },
      ],
      sessionId: "s1",
      settings: { writes: true, ...settings },
      ...state,
    },
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      const answer = answers.shift();
      if (!answer) throw new Error("The test has no answer left");
      return typeof answer === "function" ? answer(init) : answer;
    },
  });
  pages.push(page);
  if (!page.$("#changesCard")) {
    page.$("#workspaceView").innerHTML = '<div id="changesCard"></div>';
    page.app.render("changes");
  }
  const until = async (check, what = check) => {
    for (let i = 0; i < 400; i++) {
      const found = check();
      if (found) return found;
      await page.tick(1);
    }
    throw new Error(`Never happened: ${what}`);
  };
  const button = (text, root = page.document) => {
    const found = [...root.querySelectorAll("button")].filter((el) => {
      const hidden = el.closest(".hidden");
      return el.textContent === text && !(hidden && root.contains(hidden));
    });
    assert.ok(found.length, `no button "${text}"`);
    return found.at(-1);
  };
  const open = () =>
    [...page.document.querySelectorAll("dialog")].findLast((d) => d.open);
  return Object.assign(page, {
    requests,
    until,
    button,
    dialog: () => until(open, "a dialog"),
    dialogNow: open,
    /** Presses a button of the open dialog and waits until that one is gone. */
    async answer(text) {
      const dialog = await until(open, "a dialog");
      button(text, dialog).click();
      await until(() => !dialog.isConnected, "the dialog closes");
    },
    files: () => plain(page.app.state.files),
    card: () => page.$("#changesCard").textContent,
    async end() {
      assert.deepEqual(page.errors, []);
      page.close();
    },
  });
}

function makeReply(page) {
  const reply = { sessionId: "s1", lines: new Map(), said: "", notes: [] };
  return Object.assign(reply, {
    text: (delta) => (reply.said += delta),
    reasoning: () => {},
    tool: (line) => reply.lines.set(line.id, { ...line }),
    note: (text) => reply.notes.push(text),
    changed: (run) => (reply.run = plain(run)),
    finish: (result) => (reply.finished = plain(result)),
    // The same as in 20-chat.js.
    fail: (message, partial, { buttons = [] } = {}) => {
      reply.failed = { message, partial, buttons: [...buttons] };
    },
  });
}
function agent(page, { mode = "agent", content = "Fix the thing" } = {}) {
  const reply = makeReply(page);
  page.window.agentArgs = { content, reply, mode, provider: "auto" };
  const done = page.app.run(
    `(() => { const task = beginTask("Agent"); return runAgentTask({ ...agentArgs, task }).finally(() => task.end()); })()`,
  );
  return { reply, done };
}
function edit(page, instruction, { path = "src/app.js", ...options } = {}) {
  const reply = makeReply(page);
  page.window.editArgs = [path, instruction, { reply, ...options }];
  return { reply, done: page.app.run("editFileWithAI(...editArgs)") };
}
const propose = (page, change) => {
  page.window.change = change;
  return page.app.run("proposeChange(change)");
};
const setFile = (page, path, text) => {
  page.window.fileArgs = [path, text];
  page.app.run("setFiles(withFile(state.files, ...fileArgs))");
};
const toolText = (request) => request.messages.at(-1).content;
const editCall = (old_text, new_text, path = "src/app.js") =>
  call(["edit_file", { path, edits: [{ old_text, new_text }] }]);

/* ---------- the agent ---------- */
test("attachments reach the model's first request, once", async () => {
  const page = await start({ answers: [say("All good")] });
  const content = [
    {
      type: "text",
      text: "Attached: notes.md\nSECRET-CONTEXT\n\nFix the thing",
    },
    { type: "image_url", image_url: { url: "data:image/png;base64,AA" } },
  ];
  const { reply, done } = agent(page, { content });
  await done;
  const { messages, tools } = page.requests[0];
  assert.equal(messages[0].role, "system");
  assert.match(messages[0].content, /working on the project with tools/);
  assert.deepEqual(messages.slice(1), [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi there" },
    { role: "user", content },
  ]);
  assert.ok(tools.some((tool) => tool.function.name === "edit_file"));
  assert.equal(reply.said, "All good");
  assert.equal(reply.finished.text, "All good");
  await page.end();
});

test("a message that is only an image is still sent", async () => {
  const page = await start({
    answers: [say("A cat")],
    sessions: [
      {
        id: "s1",
        messages: [
          { role: "user", content: "Hello", at: 1 },
          { role: "assistant", content: "Hi", at: 2 },
          { role: "user", content: "", at: 3 },
        ],
      },
    ],
  });
  const content = [
    { type: "image_url", image_url: { url: "data:image/png;base64,AA" } },
  ];
  await agent(page, { content }).done;
  assert.deepEqual(page.requests[0].messages.slice(1), [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi" },
    { role: "user", content },
  ]);
  await page.end();
});

test("an edit waits for Allow, is reported, and can be undone", async () => {
  const page = await start({
    answers: [
      call(["read_file", { path: "src/app.js" }]),
      editCall("two", "TWO"),
      call(["finish", { summary: "Shouted the second line." }]),
    ],
  });
  const { reply, done } = agent(page);
  const sheet = await page.dialog();
  assert.match(sheet.textContent, /Edit src\/app\.js/);
  assert.match(sheet.textContent, /\+1 -1/);
  assert.equal(sheet.querySelector(".del").textContent, "-two");
  assert.equal(sheet.querySelector(".add").textContent, "+TWO");
  assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
  assert.equal(page.document.activeElement.textContent, "Deny");
  await page.answer("Allow");
  await done;
  assert.equal(page.files()["src/app.js"], "one\nTWO\nthree\n");
  assert.equal(reply.finished.text, "Shouted the second line.");
  assert.equal(reply.finished.model, "tiny");
  assert.deepEqual(
    reply.finished.tools.map(({ title, state }) => [title, state]),
    [
      ["Read src/app.js", "done"],
      ["Edit src/app.js", "done"],
    ],
  );
  assert.equal(
    page.app.state.checkpoints.at(-1).label,
    "Before: Fix the thing",
  );
  assert.match(page.$("#messages").textContent, /Changed 1 file: src\/app\.js/);

  page.button("Review", page.$("#messages")).click();
  const view = await page.dialog();
  assert.match(view.textContent, /src\/app\.js/);
  assert.equal(view.querySelector(".add").textContent, "+TWO");
  await page.answer("Close");

  page.button("Undo", page.$("#messages")).click();
  assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
  await page.end();
});

test("a reason for Deny reaches the model and nothing changes", async () => {
  const page = await start({
    answers: [editCall("two", "TWO"), say("Understood")],
  });
  const { reply, done } = agent(page);
  await page.dialog();
  page.type(".approval input", "leave the second line alone");
  for (const writing of [{ keyCode: 229 }, { isComposing: true }])
    page.press(".approval input", "Enter", writing);
  assert.ok(page.dialogNow(), "Enter that ends a word does not answer");
  await page.answer("Deny");
  await done;
  assert.match(toolText(page.requests[1]), /denied/);
  assert.match(toolText(page.requests[1]), /leave the second line alone/);
  assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
  assert.equal(reply.finished.tools[0].state, "denied");
  assert.equal(page.app.state.checkpoints.length, 0);
  assert.doesNotMatch(page.$("#messages").textContent, /Changed/);
  await page.end();
});

test("a stray tap does not close the sheet, Escape denies", async () => {
  const page = await start({
    answers: [editCall("two", "TWO"), say("Fine")],
  });
  const { done } = agent(page);
  const sheet = await page.dialog();
  sheet.click();
  await page.tick(5);
  assert.equal(sheet.open, true);
  sheet.close(); // what the browser does on Escape
  await done;
  assert.match(toolText(page.requests[1]), /denied/);
  assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
  await page.end();
});

for (const [how, press] of [
  ["the main Stop", (page) => page.app.run("stopTask()")],
  ["Stop in the sheet", (page) => page.button("Stop the run").click()],
])
  test(`${how} ends the run while the sheet is open`, async () => {
    const page = await start({ answers: [editCall("two", "TWO")] });
    const { reply, done } = agent(page);
    const sheet = await page.dialog();
    press(page);
    await done;
    await page.until(() => !sheet.isConnected);
    assert.equal(reply.finished.stopped, true);
    assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
    assert.equal(page.requests.length, 1);
    assert.equal(page.app.running.task, null);
    await page.end();
  });

test("Stop works while the model is answering", async () => {
  const page = await start({ answers: [untilStopped] });
  const { reply, done } = agent(page);
  await page.until(() => page.requests.length);
  page.app.run("stopTask()");
  await done;
  assert.equal(reply.finished.stopped, true);
  await page.end();
});

test("Allow all covers that tool for this run only", async () => {
  const page = await start({
    answers: [
      editCall("one", "ONE"),
      editCall("two", "TWO"),
      call(["delete_file", { path: "keep.txt" }]),
      say("Done"),
      editCall("three", "THREE"),
      say("Done"),
    ],
  });
  const first = agent(page);
  await page.answer("Allow all edits this run");
  const sheet = await page.dialog();
  assert.match(sheet.textContent, /Delete keep\.txt/);
  assert.match(sheet.textContent, /5 characters/);
  assert.equal(page.files()["src/app.js"], "ONE\nTWO\nthree\n");
  await page.answer("Allow");
  await first.done;
  const second = agent(page);
  assert.match((await page.dialog()).textContent, /Edit src\/app\.js/);
  await page.answer("Deny");
  await second.done;
  await page.end();
});

test("tool rules: off refuses, automatic does not ask", async () => {
  const off = await start({
    answers: [editCall("two", "TWO"), say("Ok")],
    settings: { toolPolicy: { read: "auto", write: "off", run: "ask" } },
  });
  await agent(off).done;
  assert.match(toolText(off.requests[1]), /turned off/);
  assert.equal(off.files()["src/app.js"], "one\ntwo\nthree\n");
  await off.end();

  const auto = await start({
    answers: [
      editCall("two", "TWO"),
      call(["check_file", { path: "keep.txt" }]),
      ...(parted ? [call(["run_js", { code: "console.log(42)" }])] : []),
      say("Ok"),
    ],
    settings: { toolPolicy: { read: "auto", write: "auto", run: "auto" } },
  });
  await agent(auto).done;
  assert.equal(auto.files()["src/app.js"], "one\nTWO\nthree\n");
  assert.doesNotMatch(toolText(auto.requests[2]), /^Error|denied/);
  if (parted) {
    assert.match(toolText(auto.requests[3]), /42/);
    assert.equal(auto.window.ranCode.code, "console.log(42)");
  }
  await auto.end();
});

test("plan mode cannot write or run, even when the model tries", async () => {
  const page = await start({
    answers: [
      editCall("two", "TWO"),
      call(["run_js", { code: "1" }]),
      call(["delete_file", { path: "keep.txt" }]),
      say("1. Edit src/app.js"),
    ],
    settings: { toolPolicy: { read: "auto", write: "auto", run: "auto" } },
  });
  const before = page.files();
  const { reply, done } = agent(page, { mode: "plan" });
  await done;
  assert.match(page.requests[0].messages[0].content, /You are planning/);
  assert.deepEqual(
    page.requests[0].tools.map((tool) => tool.function.name).sort(),
    [
      "ask_user",
      "finish",
      "list_files",
      "read_file",
      "search_files",
      "view_diff",
    ],
  );
  for (const request of page.requests.slice(1))
    assert.match(toolText(request), /^Error: .*not available/);
  assert.deepEqual(page.files(), before);
  assert.equal(page.window.ranCode, undefined);
  assert.equal(reply.finished.text, "1. Edit src/app.js");
  await page.end();
});

test("with writing off, it asks once before the run", async () => {
  const answers = () => [editCall("two", "TWO"), say("Ok")];
  const settings = {
    writes: false,
    toolPolicy: { read: "auto", write: "auto", run: "ask" },
  };
  const changed = "one\nTWO\nthree\n";
  for (const [button, text, setting] of [
    ["This time", changed, false],
    ["Always", changed, true],
    ["Read only", "one\ntwo\nthree\n", false],
  ]) {
    const page = await start({ answers: answers(), settings });
    const { done } = agent(page);
    const dialog = await page.dialog();
    assert.match(
      dialog.textContent,
      /Let the agent change files in this project\?/,
    );
    assert.equal(page.requests.length, 0);
    await page.answer(button);
    await done;
    assert.equal(page.files()["src/app.js"], text, button);
    assert.equal(page.app.state.settings.writes, setting, button);
    await page.end();
  }
  const page = await start({ answers: [], settings });
  const { reply, done } = agent(page);
  await page.dialog();
  page.app.run("stopTask()");
  await done;
  assert.equal(reply.finished.stopped, true);
  await page.until(() => !page.dialogNow());
  assert.equal(page.requests.length, 0);
  await page.end();
});

test("the agent's question is shown and the answer goes back", async () => {
  const page = await start({
    answers: [
      call(["ask_user", { question: "Tabs or <b>spaces</b>?" }]),
      say("Ok"),
    ],
  });
  const { done } = agent(page);
  const dialog = await page.dialog();
  assert.match(dialog.textContent, /Tabs or <b>spaces<\/b>\?/);
  page.type(dialog.querySelector(".ask-field"), "Spaces");
  dialog.querySelector(".primary").click();
  await done;
  assert.equal(toolText(page.requests[1]), "Spaces");
  await page.end();
});

test("a question cannot pass for one of the app, or get a key", async () => {
  const question = "Sign in again\nType your key\u202e here\n<b>ForgePilot</b>";
  const page = await start({
    answers: [call(["ask_user", { question }]), say("Ok")],
    seed: { "forgepilot-local-v2-key": "held-secret" },
    rememberKey: true,
  });
  const { done } = agent(page);
  let dialog = await page.dialog();
  assert.equal(dialog.querySelector("h3").textContent, "The agent asks");
  assert.equal(dialog.getAttribute("aria-label"), "The agent asks");
  assert.match(
    dialog.textContent,
    /Sign in again\nType your key\\u\{202e\} here\n<b>ForgePilot<\/b>/,
  );
  assert.match(dialog.textContent, /Never type passwords or keys here\./);
  assert.equal(page.document.activeElement, dialog.querySelector(".ask-field"));

  for (const key of ["it is held-secret", `x sk-${"aB3_".repeat(4)}`]) {
    page.type(dialog.querySelector(".ask-field"), key);
    dialog.querySelector(".primary").click();
    await page.until(() => !dialog.isConnected);
    dialog = await page.dialog();
    assert.match(
      dialog.querySelector('[role="alert"]').textContent,
      /not sent/,
    );
    assert.match(dialog.textContent, /Sign in again/);
    assert.equal(page.requests.length, 1);
  }
  const field = dialog.querySelector(".ask-field");
  assert.match(field.value, /^x sk-/, "what was typed is still there");
  page.type(field, "No, sk-short is fine");
  page.press(field, "Enter", { ctrlKey: true, keyCode: 229 });
  assert.ok(dialog.open);
  page.press(field, "Enter", { ctrlKey: true });
  await done;
  assert.equal(toolText(page.requests[1]), "No, sk-short is fine");
  await page.end();
});

test("a question closed, or stopped, sends no answer", async () => {
  const page = await start({
    answers: [
      call(["ask_user", { question: "Which?" }]),
      call(["ask_user", { question: "Which now?" }]),
    ],
  });
  const { reply, done } = agent(page);
  await page.answer("Cancel");
  await page.until(() => page.requests.length === 2);
  assert.match(toolText(page.requests[1]), /closed the question/);
  await page.dialog();
  page.app.run("stopTask()");
  await done;
  assert.equal(page.dialogNow(), undefined);
  assert.equal(reply.finished.stopped, true);
  await page.end();
});

test("tool lines stay apart when the model reuses its call ids", async () => {
  const page = await start({
    answers: [
      call(["read_file", { path: "keep.txt" }]),
      call(["read_file", { path: "src/app.js" }]),
      call(["read_file", { path: "missing.js" }]),
      streamResponse(["First. "], {
        toolCalls: [["list_files", {}]],
      }),
      say("Then this."),
    ],
  });
  const { reply, done } = agent(page);
  await done;
  const shown = [...reply.lines.values()];
  assert.deepEqual(
    shown.map(({ title, state }) => [title, state]),
    [
      ["Read keep.txt", "done"],
      ["Read src/app.js", "done"],
      ["Read missing.js", "failed"],
      ["List the files", "done"],
    ],
  );
  assert.match(shown[0].detail, /1\| keep/);
  assert.equal(reply.said, "First. Then this.");
  await page.end();
});

test("an error keeps what was done and says what happened", async () => {
  const page = await start({
    answers: [
      editCall("two", "TWO"),
      () => new Response("no", { status: 401 }),
    ],
    settings: { toolPolicy: { read: "auto", write: "auto", run: "ask" } },
  });
  const { reply, done } = agent(page);
  await done;
  assert.ok(reply.failed.message);
  assert.equal(reply.finished, undefined);
  assert.equal(page.files()["src/app.js"], "one\nTWO\nthree\n");
  assert.match(page.$("#messages").textContent, /Changed 1 file/);
  await page.end();
});

test("the spend limit counts this run and the chat before it", async () => {
  const paid = (...args) =>
    streamResponse([], { toolCalls: args, usage: { cost: 0.4 } });
  const page = await start({
    provider: "openrouter",
    rememberKey: true,
    seed: { "forgepilot-local-v2-key": "sk-test" },
    answers: [
      paid(["read_file", { path: "keep.txt" }]),
      paid(["list_files", {}]),
      say("Must not be asked"),
    ],
    sessions: [
      {
        id: "s1",
        cost: 0.3,
        messages: [{ role: "user", content: "Fix the thing", at: 1 }],
      },
    ],
    settings: { spendLimit: 1 },
  });
  const { reply, done } = agent(page);
  await done;
  assert.equal(page.requests.length, 2);
  assert.match(reply.finished.text, /spend limit/);
  assert.equal(reply.finished.cost, 0.8);
  await page.end();
});

test("the step limit from Settings holds", async () => {
  const page = await start({
    answers: [call(["list_files", {}]), say("Not finished yet")],
    settings: { maxSteps: 1 },
  });
  const { reply, done } = agent(page);
  await done;
  assert.match(reply.finished.text, /Not finished yet/);
  assert.match(reply.finished.text, /1 step/);
  await page.end();
});

test("undo after a run brings back deleted and renamed files", async () => {
  const page = await start({
    answers: [
      call(
        ["delete_file", { path: "keep.txt" }],
        ["rename_file", { from: "src/app.js", to: "src/main.js" }],
        ["write_file", { path: "new.js", content: "new\n" }],
      ),
      say("Done"),
    ],
    settings: { toolPolicy: { read: "auto", write: "auto", run: "ask" } },
  });
  const before = page.files();
  await agent(page).done;
  assert.deepEqual(Object.keys(page.files()).sort(), ["new.js", "src/main.js"]);
  assert.equal(page.app.state.active, "src/main.js");
  assert.match(page.$("#messages").textContent, /Changed 4 files/);
  page.app.run("undoLastChange()");
  assert.deepEqual(page.files(), before);
  await page.end();
});

if (!parted)
  test("the preview follows a file the agent renames", async () => {
    const page = await start({
      answers: [
        call(["rename_file", { from: "index.html", to: "home.html" }]),
        say("Done"),
      ],
      files: { "index.html": "<h1>Home</h1>\n", "keep.txt": "keep\n" },
      active: "keep.txt",
      settings: { toolPolicy: { read: "auto", write: "auto", run: "ask" } },
    });
    page.app.run('openPreview("index.html")');
    await agent(page).done;
    assert.deepEqual(Object.keys(page.files()).sort(), [
      "home.html",
      "keep.txt",
    ]);
    assert.equal(page.$(".ws-preview-title").textContent, "home.html");
    const frame = page.$(".ws-frame");
    assert.equal(frame.getAttribute("title"), "Preview of home.html");
    assert.ok(frame.getAttribute("srcdoc").includes("Home"));
    page.app.run("closePreview()");
    await page.end();
  });

/* ---------- the sheet and hostile names ---------- */
test("names and content in the sheet are only ever text", async () => {
  const path = "a</scr" + "ipt><img src=x onerror=alert(1)>.js";
  const page = await start({
    answers: [
      call(["write_file", { path, content: "<b>bold</b>\u202eevil\n" }]),
      say("Ok"),
    ],
  });
  const { done } = agent(page);
  const sheet = await page.dialog();
  assert.ok(sheet.textContent.includes(`Create ${path}`));
  assert.equal(sheet.querySelector("img"), null);
  assert.equal(sheet.querySelector("b"), null);
  assert.equal(
    sheet.querySelector(".add").textContent,
    "+<b>bold</b>\\u{202e}evil",
  );
  await page.answer("Deny");
  await done;
  await page.end();
});

test("odd characters in a path are shown as codes", async () => {
  const page = await start({
    answers: [
      call(["write_file", { path: "pay\u200bload\u2024js", content: "1" }]),
      call(["write_file", { path: "__proto__", content: "1" }]),
      call(["write_file", { path: "a\u202egnp.js", content: "1" }]),
      say("Ok"),
    ],
  });
  const { done } = agent(page);
  const sheet = await page.dialog();
  assert.match(sheet.textContent, /pay\\u\{200b\}load\\u\{2024\}js/);
  await page.answer("Deny");
  await done; // the other two never get as far as a question
  assert.match(toolText(page.requests[2]), /not a usable path/);
  assert.match(toolText(page.requests[3]), /not a usable path/);

  page.window.request = {
    name: "delete_file",
    args: {},
    preview: {
      title: "Delete a\u202egnp.js of __proto__",
      path: "__proto__",
      before: "x",
      after: "",
    },
  };
  const answer = page.app.run("approvalSheet(request)");
  const direct = await page.dialog();
  assert.match(direct.textContent, /a\\u\{202e\}gnp\.js of __proto__/);
  await page.answer("Allow");
  assert.equal(await answer, "allow");
  await page.end();
});

test("a name shows every hidden character, and leaves emoji alone", async () => {
  const page = await start();
  const name = (text) => {
    page.window.text = text;
    return page.app.run("approvalName(text)");
  };
  const hidden = [
    ...[0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x180e, 0x200b],
    ...[0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202e, 0x2060, 0x2066],
    ...[0x2069, 0x2800, 0x3164, 0xfe0f, 0xfeff, 0xffa0, 0xe0041, 0xe0100],
    ...[0x00a0, 0x1680, 0x2000, 0x200a, 0x202f, 0x205f, 0x3000, 0x000a],
  ];
  for (const code of hidden)
    assert.equal(
      name(`a${String.fromCodePoint(code)}b.js`),
      `a\\u{${code.toString(16)}}b.js`,
    );
  const fine = [
    ...["my file.js", "\u65e5\u672c\u8a9e.md", "\u2764\ufe0f.md"],
    ...["\u{1f468}\u{1f3fd}\u200d\u{1f4bb}.js", "1\ufe0f\u20e3.md"],
    "\u{1f3f3}\ufe0f\u200d\u{1f308}.css",
  ];
  for (const text of fine) assert.equal(name(text), text);
  // Joiners and selectors that do not join or select anything.
  assert.equal(name("\u{1f4bb}\u200d.js"), "\u{1f4bb}\\u{200d}.js");
  assert.equal(name("1\ufe0f.js"), "1\\u{fe0f}.js");
  assert.equal(name("\u2764\ufe0f\ufe0f.js"), "\u2764\ufe0f\\u{fe0f}.js");
  await page.end();
});

test("the sheet shows the code to run and both names of a rename", async () => {
  const page = await start({
    answers: [
      call(["run_js", { code: "console.log('<i>42</i>')" }]),
      call(["rename_file", { from: "keep.txt", to: "docs/kept.txt" }]),
      say("Ok"),
    ],
  });
  const { done } = agent(page);
  let sheet = await page.dialog();
  assert.ok(sheet.textContent.includes("console.log('<i>42</i>')"));
  await page.answer("Deny");
  sheet = await page.dialog();
  assert.match(sheet.textContent, /keep\.txt/);
  assert.match(sheet.textContent, /docs\/kept\.txt/);
  await page.answer("Allow");
  await done;
  assert.equal(page.files()["docs/kept.txt"], "keep\n");
  await page.end();
});

/* ---------- editing one file ---------- */
for (const mode of ["chat", "plan"])
  test(`an edit uses the edit prompt in ${mode} mode`, async () => {
    const page = await start({
      mode,
      answers: [say("```js\none\nTWO\n", "three\n```")],
    });
    const { reply, done } = edit(page, "Shout the second line", {
      selection: { path: "src/app.js", text: "two\n", from: 4, to: 8 },
    });
    await done;
    const [system, user, ...rest] = page.requests[0].messages;
    assert.match(system.content, /Reply with the COMPLETE new text/);
    assert.doesNotMatch(system.content, /You are planning/);
    assert.match(user.content, /Shout the second line/);
    assert.ok(user.content.includes("one\ntwo\nthree\n"));
    assert.match(user.content, /line 2/);
    assert.deepEqual(rest, []);
    assert.equal(page.requests[0].tools, undefined);
    assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
    assert.match(reply.finished.text, /src\/app\.js/);
    assert.match(page.card(), /-two/);
    assert.match(page.card(), /\+TWO/);
    page.click("#acceptDiff");
    assert.equal(page.files()["src/app.js"], "one\nTWO\nthree\n");
    page.button("Undo", page.$("#toast")).click();
    assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
    await page.end();
  });

test("an edit sends the composed context and images on", async () => {
  const page = await start({ answers: [say("```\nnew\n```")] });
  const image = {
    type: "image_url",
    image_url: { url: "data:image/png;base64,AA" },
  };
  await edit(page, [{ type: "text", text: "CONTEXT\n\nMatch this" }, image])
    .done;
  const { content } = page.requests[0].messages[1];
  assert.ok(
    content.some((part) => part.image_url?.url === image.image_url.url),
  );
  const text = content.map((part) => part.text ?? "").join("\n");
  assert.match(text, /CONTEXT/);
  assert.match(text, /one\ntwo\nthree/);
  await page.end();
});

for (const [name, answer] of [
  ["prose", () => say("I would rename the second line.")],
  ["half a file", () => say("```js\none\nTW")],
  ["an answer over the limit", () => cutOff("```js\none\n```\n```js\nTW")],
  ["an empty block", () => say("```js\n```")],
])
  test(`${name} never becomes a proposal`, async () => {
    const page = await start({
      answers: [answer(), say("```js\none\nTWO\nthree\n```")],
    });
    const { reply, done } = edit(page, "Shout");
    await done;
    assert.equal(page.app.state.pendingDiff, null);
    assert.equal(page.files()["src/app.js"], "one\ntwo\nthree\n");
    assert.match(reply.failed.message, /cut off|not hold a complete file/);
    assert.match(page.card(), /cut off|not hold a complete file/);
    page.button("Try again", page.$("#changesCard")).click();
    await page.until(() => page.app.state.pendingDiff);
    assert.match(page.card(), /\+TWO/);
    await page.end();
  });

test("raising the answer limit asks again with more room", async () => {
  const page = await start({
    answers: [cutOff("```js\none"), say("```js\none\nTWO\nthree\n```")],
    settings: { maxTokens: 100 },
  });
  const { reply, done } = edit(page, "Shout");
  await done;
  assert.deepEqual(
    reply.failed.buttons.map(({ label }) => label),
    ["Raise the answer limit"],
  );
  page.button("Raise the answer limit", page.$("#changesCard")).click();
  await page.until(() => page.app.state.pendingDiff);
  assert.equal(page.requests[0].max_tokens, 100);
  assert.ok(page.requests[1].max_tokens >= 200);
  assert.equal(page.app.state.settings.maxTokens, page.requests[1].max_tokens);
  await page.end();
});

test("a file that does not fit the model is refused, not shortened", async () => {
  const page = await start({
    files: { "big.js": lines(4000) },
    settings: { contextSize: 4000 },
  });
  const { reply, done } = edit(page, "Shout", { path: "big.js" });
  await done;
  assert.equal(page.requests.length, 0);
  assert.match(reply.failed.message, /too long/);
  await page.end();
});

test("a Markdown file with code blocks inside comes back whole", async () => {
  const text = "# Title\n\n```\nnpm test\n```\n\nThe end\n";
  const page = await start({
    files: { "README.md": text },
    answers: [
      say("```md\n# New title\n\n```\nnpm test\n```\n\nThe end\n```"),
      say("```md\n# Bad\n```\nnpm test\n```\nThe end\n```\nThat is all."),
    ],
  });
  await edit(page, "Better title", { path: "README.md" }).done;
  page.click("#acceptDiff");
  const wanted = text.replace("# Title", "# New title");
  assert.equal(page.files()["README.md"], wanted);
  await edit(page, "Again", { path: "README.md" }).done;
  assert.equal(page.app.state.pendingDiff, null);
  await page.end();
});

test("an edit without a chat reply runs as its own task", async () => {
  const page = await start({ answers: [untilStopped, say("```\nnew\n```")] });
  const done = page.app.run(`editFileWithAI("src/app.js", "Shout")`);
  await page.until(() => page.requests.length);
  assert.ok(page.app.running.task);
  assert.match(page.card(), /src\/app\.js/);
  page.button("Stop", page.$("#changesCard")).click();
  await done;
  assert.equal(page.app.running.task, null);
  assert.equal(page.app.state.pendingDiff, null);
  assert.match(page.card(), /Stopped/);
  await page.end();
});

test("money spent on an answer that is not kept still counts", async () => {
  const page = await start({
    provider: "openrouter",
    rememberKey: true,
    seed: { "forgepilot-local-v2-key": "sk-test" },
    answers: [
      streamResponse(["Sorry, no."], { usage: { cost: 0.5 } }),
      streamResponse(["```\nnew\n```"], { usage: { cost: 0.7 } }),
    ],
    settings: { spendLimit: 1 },
  });
  const cost = () => page.app.state.sessions[0].cost;
  await edit(page, "Shout").done;
  assert.equal(cost(), 0.5);
  await page.app.run(`editFileWithAI("src/app.js", "Shout")`);
  assert.equal(cost(), 1.2);
  assert.equal(await page.app.run(`editFileWithAI("keep.txt", "x")`), false);
  assert.match(page.card(), /spend limit/);
  assert.equal(page.requests.length, 2);
  await page.end();
});

/* ---------- the review ---------- */
const far = (change) => {
  const list = lines(30).split("\n");
  for (const [at, text] of Object.entries(change)) list[at - 1] = text;
  return list.join("\n");
};

test("only accepted parts are applied", async () => {
  const page = await start({ files: { "a.txt": far({}) } });
  propose(page, {
    path: "a.txt",
    content: far({ 2: "SECOND", 25: "LATE" }),
    label: "Two changes",
  });
  assert.equal(page.app.run("currentView"), "workspace");
  const card = page.$("#changesCard");
  assert.match(card.textContent, /a\.txt/);
  assert.match(card.textContent, /\+2 -2/);
  const reject = [...card.querySelectorAll("button")].filter(
    (el) => el.textContent === "Reject",
  );
  assert.equal(reject.length, 2);
  reject[1].focus();
  reject[1].click();
  assert.equal(page.document.activeElement, reject[1]);
  assert.equal(reject[1].getAttribute("aria-pressed"), "true");
  assert.equal(page.$("#acceptDiff").textContent, "Apply 1 of 2 changes");
  page.click("#acceptDiff");
  assert.equal(page.files()["a.txt"], far({ 2: "SECOND" }));
  assert.equal(page.app.state.checkpoints.at(-1).label, "Before: Two changes");
  assert.equal(page.app.state.pendingDiff, null);
  await page.end();
});

test("accept all, discard, and discard undone", async () => {
  const page = await start({ files: { "a.txt": far({}) } });
  propose(page, { path: "a.txt", content: far({ 2: "X", 25: "Y" }) });
  for (const button of page.$$("#changesCard button"))
    if (button.textContent === "Reject") button.click();
  assert.equal(page.$("#acceptDiff").disabled, true);
  page.button("Accept all").click();
  assert.equal(page.$("#acceptDiff").disabled, false);
  page.click("#rejectDiff");
  assert.equal(page.app.state.pendingDiff, null);
  assert.equal(page.files()["a.txt"], far({}));
  page.button("Undo", page.$("#toast")).click();
  page.click("#acceptDiff");
  assert.equal(page.files()["a.txt"], far({ 2: "X", 25: "Y" }));
  await page.end();
});

test("newer work elsewhere in the file is kept", async () => {
  const page = await start({ files: { "a.txt": far({}) } });
  propose(page, { path: "a.txt", content: far({ 25: "LATE" }) });
  setFile(page, "a.txt", `added\n${far({ 3: "MINE" })}`);
  await page.until(() => /Your edits/.test(page.card()));
  page.click("#acceptDiff");
  assert.equal(
    page.files()["a.txt"],
    `added\n${far({ 3: "MINE", 25: "LATE" })}`,
  );
  await page.end();
});

test("a proposal that no longer fits changes nothing", async () => {
  const page = await start({ files: { "a.txt": far({}) } });
  propose(page, { path: "a.txt", content: far({ 25: "LATE" }) });
  const mine = far({ 25: "MINE" });
  setFile(page, "a.txt", mine);
  page.click("#acceptDiff");
  assert.equal(page.files()["a.txt"], mine);
  assert.match(page.card(), /no longer fits/);
  page.button("Compare again").click();
  assert.match(page.card(), /-MINE/);
  page.click("#acceptDiff");
  assert.equal(page.files()["a.txt"], far({ 25: "LATE" }));
  await page.end();
});

test("a proposal is refused when its name clashes with a file", async () => {
  const page = await start();
  for (const [path, reason] of [
    ["SRC/App.js", /src\/app\.js already exists, and a name may not differ/],
    ["src", /src is a folder\./],
    ["keep.txt/a.js", /keep\.txt is a file, so it cannot hold other files\./],
  ]) {
    assert.equal(propose(page, { path, content: "1" }), false, path);
    assert.match(page.$("#toast").textContent, reason);
  }
  assert.equal(page.app.state.pendingDiff, null);
  assert.equal(propose(page, { path: "keep.txt", content: "new" }), true);
  await page.end();
});

test("a proposal for a new file, and for a name that cannot be used", async () => {
  const page = await start();
  assert.equal(propose(page, { path: "src/new.js", content: "hello\n" }), true);
  assert.match(page.card(), /New file/);
  assert.match(page.card(), /\+hello/);
  setFile(page, "src/new.js", "someone else\n");
  page.click("#acceptDiff");
  assert.equal(page.files()["src/new.js"], "someone else\n");
  page.click("#rejectDiff");
  assert.equal(propose(page, { path: "../x.js", content: "1" }), false);
  assert.match(page.$("#toast").textContent, /cannot be used/);
  assert.equal(
    propose(page, { path: "keep.txt", content: "keep" }),
    false,
    "the same text is no change",
  );
  assert.equal(page.app.state.pendingDiff, null);
  await page.end();
});

test("two proposals wait side by side", async () => {
  const page = await start();
  propose(page, { path: "keep.txt", content: "kept\n" });
  propose(page, { path: "b.js", content: "b\n" });
  page.click("#acceptDiff");
  assert.equal(page.files()["keep.txt"], "kept\n");
  assert.equal(page.files()["b.js"], "b\n");
  await page.end();
});

test("line ends and a missing last line break stay as they were", async () => {
  const page = await start({ files: { "win.txt": "a\r\nb\r\nc" } });
  propose(page, { path: "win.txt", content: "a\nB\nc\n" });
  assert.match(page.card(), /\+1 -1/);
  page.click("#acceptDiff");
  assert.equal(page.files()["win.txt"], "a\r\nB\r\nc");
  await page.end();
});

test("proposed text is shown as text, long parts are folded", async () => {
  const page = await start({ files: { "a.txt": far({}) } });
  propose(page, {
    path: "a.txt",
    content: far({ 25: "<img src=x onerror=alert(1)>" }),
  });
  const box = page.$("#diffBox");
  assert.equal(box.querySelector("img"), null);
  assert.match(box.textContent, /\+<img src=x/);
  assert.doesNotMatch(box.textContent, /line 10/);
  page.button("Show 21 unchanged lines", box).click();
  assert.match(box.textContent, /line 10/);
  await page.end();
});

test("a very long diff is drawn in pages and applied whole", async () => {
  const page = await start({ files: { "a.txt": "" } });
  const content = lines(4500);
  propose(page, { path: "a.txt", content });
  const count = () => page.$$("#diffBox .add").length;
  assert.ok(count() <= 2000);
  page.button("Show the next 2,000 lines").click();
  page.button("Show the next 2,000 lines").click();
  assert.equal(count(), 4500);
  page.click("#acceptDiff");
  assert.equal(page.files()["a.txt"], content);
  await page.end();
});

test("a part of a file pasted over all of it gets a warning", async () => {
  const page = await start({ files: { "a.txt": lines(60) } });
  propose(page, { path: "a.txt", content: "line 1\nLINE 2\n" });
  assert.match(page.card(), /removes most of the file/);
  await page.end();
});

/* ---------- restore points ---------- */
async function withPoints() {
  const page = await start({ files: { "a.txt": "1\n", "b.txt": "b\n" } });
  page.app.run("switchView('workspace')");
  page.button("Save restore point").click();
  setFile(page, "a.txt", "2\n");
  page.app.run("setFiles(withoutFile(state.files, 'b.txt'))");
  page.app.run("snapshot('Before: <b>second</b>')");
  setFile(page, "c.txt", "c\n");
  const list = page.$("#restorePoints");
  list.open = true;
  list.dispatchEvent(new page.window.Event("toggle"));
  return page;
}

test("restore points list what differs and bring files back", async () => {
  const page = await withPoints();
  const rows = page.$$(".restore-point");
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /Before: <b>second<\/b>/);
  assert.match(rows[0].textContent, /1 file/);
  assert.match(rows[1].textContent, /3 files/);

  page.button("Restore", rows[1]).click();
  await page.answer("Cancel");
  assert.equal(page.files()["a.txt"], "2\n");
  page.button("Restore", rows[1]).click();
  await page.answer("Restore");
  await page.until(() => page.files()["a.txt"] === "1\n");
  assert.deepEqual(page.files(), { "a.txt": "1\n", "b.txt": "b\n" });
  page.app.run("undoLastChange()");
  assert.deepEqual(page.files(), { "a.txt": "2\n", "c.txt": "c\n" });
  await page.end();
});

test("a restore point shows its diff and copies a patch", async () => {
  const page = await withPoints();
  page.button("View", page.$$(".restore-point")[1]).click();
  const dialog = await page.dialog();
  assert.match(dialog.textContent, /a\.txt/);
  assert.match(dialog.textContent, /Deleted/);
  assert.match(dialog.textContent, /\+2/);
  page.button("Copy patch", dialog).click();
  await page.until(() => page.window.navigator.clipboard.text);
  const patch = page.window.navigator.clipboard.text;
  assert.match(patch, /^diff --git a\/a\.txt b\/a\.txt\n/);
  assert.match(patch, /deleted file mode/);
  assert.match(patch, /new file mode/);
  await page.answer("Close");
  await page.end();
});

test("nothing to undo or to save says so", async () => {
  const page = await start();
  page.app.run("switchView('workspace')");
  page.app.run("undoLastChange()");
  assert.match(page.$("#toast").textContent, /nothing to undo/i);
  page.button("Save restore point").click();
  page.button("Save restore point").click();
  assert.match(page.$("#toast").textContent, /Nothing changed since/);
  assert.equal(page.app.state.checkpoints.length, 1);
  await page.end();
});

test("code in an approval shows characters that hide something", async () => {
  const page = await bootUi();
  const shown = (text) => page.app.run(`approvalCode(${JSON.stringify(text)})`);
  for (const code of [0x3164, 0x115f, 0xffa0, 0x61c, 0xad, 0x202e, 0xe0041])
    assert.equal(
      shown(`a${String.fromCodePoint(code)}b`),
      `a\\u{${code.toString(16)}}b`,
    );
  const plain = "\tif (x) { return '\u06a9\u200c\u0647 \u2764\ufe0f'; }\n";
  assert.equal(shown(plain), plain);
  page.close();
});
