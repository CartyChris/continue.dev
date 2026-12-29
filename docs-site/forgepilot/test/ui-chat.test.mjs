import assert from "node:assert/strict";
import { test } from "node:test";
import { bootUi, streamResponse } from "./helpers/ui.mjs";

// The other parts of the interface are replaced by stand-ins that note their
// calls, also when the whole interface is built.
const others =
  "openSheet runAgentTask editFileWithAI proposeChange insertAtCursor " +
  "openPreview openImport exportWorkspaceFile currentSelection " +
  "currentProblems suggestModel openFile";
const stubs = `
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("data-name", name);
    return svg;
  }
  ${others
    .split(" ")
    .map((name) => `function ${name}() { return null; }`)
    .join("\n")}
`;
const standIns = `
  globalThis.calls = [];
  for (const name of "proposeChange insertAtCursor openPreview openImport openFile".split(" "))
    eval(name + " = (...args) => { calls.push([name, ...args]); }");
  openSheet = (items, title) => {
    calls.push(["openSheet", title]);
    globalThis.sheet = items;
  };
  runAgentTask = async (options) => {
    calls.push(["runAgentTask", options]);
    await globalThis.agentWork?.(options);
    options.reply.finish({ text: "Agent done", cost: 0, tools: [] });
  };
  editFileWithAI = async (path, instruction, options) => {
    calls.push(["editFileWithAI", path, instruction, options]);
    options.reply.finish({ text: "Edit done" });
  };
  currentSelection = () => globalThis.selection ?? null;
  suggestModel = (text) =>
    /big/.test(text)
      ? { id: "maker/large", reason: "It reads long text." }
      : null;
`;
const files = {
  "src/app.js": "const app = 1;\n",
  "src/other.js": "const other = 2;\n",
};
const cloud = { provider: "openrouter", rememberKey: true, files };
const keySeed = { "forgepilot-local-v2-key": "sk-or-test" };

/** Boots the chat with a cloud model. Requests go to `answer(body, n)`. */
async function open(t, { state, seed, answer, ...options } = {}) {
  const requests = [];
  const page = await bootUi({
    parts: ["20", "22", "24"],
    stubs,
    state: { ...cloud, ...state },
    seed: { ...keySeed, ...seed },
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      return answer
        ? answer(body, requests.length, init)
        : streamResponse(["Fine", " answer"]);
    },
    ...options,
  });
  t.after(() => {
    page.close();
    assert.deepEqual(page.errors, []);
  });
  page.app.run(standIns);
  page.requests = requests;
  // Values from the page have the page's own Object, so compare plain copies.
  page.plain = (value) => JSON.parse(JSON.stringify(value));
  page.calls = (name) =>
    page.window.calls.filter(([called]) => called === name);
  page.session = () =>
    page.app.state.sessions.find(({ id }) => id === page.app.state.sessionId);
  page.texts = (id = page.app.state.sessionId) =>
    page.plain(
      page.app.state.sessions
        .find((item) => item.id === id)
        .messages.map(({ content }) => content),
    );
  page.shown = () => page.$("#messages").textContent;
  page.until = async (check, what = check) => {
    for (let i = 0; i < 200; i += 1) {
      if (check()) return;
      await page.tick(5);
    }
    assert.fail(`Never happened: ${what}\n${page.shown()}`);
  };
  page.idle = () => page.until(() => !page.app.running.task, "idle");
  page.send = async (text) => {
    page.type("#prompt", text);
    page.click("#sendPrompt");
    await page.idle();
    await page.tick();
  };
  page.sheet = (label) =>
    page.window.sheet.find((item) => item.label === label).run();
  page.act = (message, name) =>
    page.click(message.querySelector(`[data-chat-act="${name}"]`));
  return page;
}

/** An answer whose text the test sends piece by piece. */
function slowAnswer() {
  const encoder = new TextEncoder();
  let controller;
  const stream = new ReadableStream({ start: (c) => (controller = c) });
  const event = (delta) =>
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
  return {
    respond: (init) => {
      init.signal.addEventListener("abort", () =>
        controller.error(new DOMException("Stopped", "AbortError")),
      );
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      });
    },
    send: (content) => controller.enqueue(encoder.encode(event({ content }))),
    think: (reasoning) =>
      controller.enqueue(encoder.encode(event({ reasoning }))),
    end: () => {
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
    fail: () => controller.error(new TypeError("network")),
  };
}
const failure = (status = 400) =>
  new Response(JSON.stringify({ error: { message: "Bad model" } }), {
    status,
    headers: { "content-type": "application/json" },
  });
const user = (content, more) => ({ role: "user", content, at: 1, ...more });
const assistant = (content, more) => ({
  role: "assistant",
  content,
  at: 2,
  ...more,
});
const session = (id, messages, more) => ({
  ...{ id, title: id, createdAt: 1, updatedAt: Date.now(), mode: "chat" },
  ...{ cost: 0, messages, ...more },
});
const lastText = (request) => request.messages.at(-1).content;

/* ---------- the conversation ---------- */
test("a message is sent once, exactly as typed, and answered", async (t) => {
  const page = await open(t);
  const typed = "  Why does <b>this</b> fail?\n```html\n<img src=x>\n```\n";
  await page.send(typed);

  const { messages } = page.requests[0];
  assert.deepEqual(
    messages.map(({ role }) => role),
    ["system", "user"],
  );
  assert.equal(messages[1].content, typed);
  assert.equal(page.session().messages[0].content, typed);
  assert.equal(page.$(".msg.user .chat-typed").textContent, typed);
  assert.equal(page.$$(".msg.user img").length, 0);
  assert.match(page.$(".msg.ai .md").textContent, /Fine answer/);
  assert.equal(page.$("#prompt").value, "");
  assert.ok(!page.$("#assistantPanel").classList.contains("collapsed"));
});

test("HTML survives in the next request, after a reload and in Share", async (t) => {
  const typed = "Fix <div onclick='x()'>&amp;</div>";
  const first = await open(t, {
    answer: () => streamResponse(["Use `<p>` & <b>that</b>"]),
  });
  await first.send(typed);
  await first.send("And now?");
  assert.deepEqual(
    first.requests[1].messages.slice(1).map(({ content }) => content),
    [typed, "Use `<p>` & <b>that</b>", "And now?"],
  );
  first.app.save(true);
  const saved = JSON.parse(first.window.localStorage["forgepilot-local-v2"]);

  const shared = [];
  const page = await open(t, { state: saved });
  assert.ok(page.shown().includes(typed), "the chat is drawn after a reload");
  assert.equal(page.$$(".msg").length, 4);
  page.window.navigator.canShare = () => true;
  page.window.navigator.share = async (data) => shared.push(data);
  await page.app.run("shareChat()");
  const text = await shared[0].files[0].text();
  assert.ok(text.includes(typed));
  assert.ok(text.includes("Use `<p>` & <b>that</b>"));
});

test("hostile Markdown and hostile saved fields stay text", async (t) => {
  const hostile =
    '<img src=x onerror="alert(1)"> <script>bad()</scr' +
    "ipt> [x](javascript:alert(1))\n```js\n<svg onload=alert(1)>\n```";
  const page = await open(t, {
    state: {
      sessions: [
        session("<img src=y>", [
          user("<iframe>", { ctx: ["<b>file</b>"] }),
          assistant(hostile, {
            reasoning: "<img src=z>",
            tools: [
              { state: "done", title: { a: 1 }, detail: { toString: 1 } },
              { state: "constructor", title: "<img src=t>" },
            ],
          }),
        ]),
      ],
    },
  });
  for (const tag of ["img", "script", "iframe", "svg[onload]"])
    assert.equal(page.$$(`#messages ${tag}`).length, 0, tag);
  assert.equal(page.$$("#messages a[href^=javascript]").length, 0);
  assert.equal(page.$$("#chatSessions img").length, 0);
  assert.ok(page.shown().includes('<img src=x onerror="alert(1)">'));
  assert.ok(page.shown().includes("<img src=t>"));
});

test("code blocks: copy, apply to the named file, ask for a file, insert", async (t) => {
  const page = await open(t, {
    answer: () =>
      streamResponse([
        "```js src/app.js\nlet a = 1 < 2;\n```\n",
        "```js\nlet b;\n```\n```js ../../etc/x.js\nlet c;\n```",
      ]),
  });
  await page.send("Change it");
  const button = (block, action) =>
    page
      .$$(".code-block")
      [block].querySelector(`[data-code-action="${action}"]`);
  page.click(button(0, "copy"));
  await page.tick();
  assert.equal(page.window.navigator.clipboard.text, "let a = 1 < 2;\n");
  page.click(button(0, "insert"));
  assert.deepEqual(page.plain(page.calls("insertAtCursor")), [
    ["insertAtCursor", "let a = 1 < 2;\n"],
  ]);
  page.click(button(0, "apply"));
  await page.tick();
  assert.deepEqual(page.plain(page.calls("proposeChange")[0][1]), {
    path: "src/app.js",
    content: "let a = 1 < 2;\n",
    label: "From the chat",
  });

  // No name, or one outside the project: the person picks the file.
  for (const block of [1, 2]) {
    page.click(button(block, "apply"));
    await page.tick();
    page.$("dialog select").value = "src/other.js";
    page.click("dialog .primary");
    await page.until(() => page.calls("proposeChange").length === block + 1);
    assert.equal(page.calls("proposeChange").at(-1)[1].path, "src/other.js");
  }
  page.click(button(1, "apply"));
  await page.tick();
  page.$("dialog select").value = "";
  page
    .$("dialog select")
    .dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.ok(!page.$("dialog input").classList.contains("hidden"));
  page.type("dialog input", "lib/new.js");
  page.click("dialog .primary");
  await page.until(() => page.calls("proposeChange").length === 4);
  assert.equal(page.calls("proposeChange").at(-1)[1].path, "lib/new.js");
  // A new file cannot take a name that is in use.
  for (const [name, reason] of [
    ["src/app.js", /src\/app\.js already exists\./],
    ["src/APP.js", /src\/app\.js already exists, and a name may not differ/],
    ["src", /src is a folder\./],
    ["../x.js", /That name cannot be used\./],
  ]) {
    page.click(button(1, "apply"));
    await page.tick();
    page.$("dialog select").value = "";
    page.type("dialog input", name);
    page.click("dialog .primary");
    await page.tick(5);
    assert.match(page.$("#toast").textContent, reason);
    assert.equal(page.calls("proposeChange").length, 4, name);
  }
});

test("code buttons work outside the chat too", async (t) => {
  const page = await open(t);
  page.window.shown = page.app.run(
    'renderMarkdown("```js src/app.js\\nlet a;\\n```", { actions: true })',
  );
  page.$("#arenaView").innerHTML = page.window.shown;
  page.click('#arenaView [data-code-action="copy"]');
  await page.tick();
  assert.equal(page.window.navigator.clipboard.text, "let a;\n");
  page.click('#arenaView [data-code-action="apply"]');
  await page.tick();
  assert.equal(page.calls("proposeChange").length, 1);
});

test("Insert says where the code went when the chat covers the editor", async (t) => {
  const answer = () => streamResponse(["```js\nlet a;\n```"]);
  const insert = async (page) => {
    page.app.run('switchView("workspace")');
    await page.send("Code");
    page.click('#messages [data-code-action="insert"]');
    assert.equal(page.calls("insertAtCursor").length, 1);
    return page.$("#toast");
  };
  const state = { active: "src/app.js" };
  const phone = await open(t, { answer, state });
  const toast = await insert(phone);
  assert.match(toast.textContent, /src\/app\.js/);
  assert.equal(toast.querySelector("button").textContent, "Show");
  phone.click("#toast button");
  assert.ok(phone.$("#assistantPanel").classList.contains("collapsed"));
  assert.equal(phone.calls("openFile")[0][1], "src/app.js");

  const media = { "(min-width: 1100px)": true };
  const wide = await insert(await open(t, { answer, state, media }));
  assert.ok(!wide.classList.contains("show"));
  // The editor says itself that no file is open.
  const page = await open(t, { answer });
  page.app.run("setFiles({})");
  assert.ok(!(await insert(page)).classList.contains("show"));
});

test("Try again asks for the last answer anew, with the same context", async (t) => {
  const page = await open(t, {
    answer: (_body, n) => streamResponse([`Answer ${n}`]),
  });
  await page.send("Look at @src/app.js");
  page.app.state = { ...page.app.state, active: "src/other.js" };
  assert.equal(page.$$(".msg.last").length, 1);
  page.act(page.$(".msg.ai.last"), "retry");
  await page.idle();
  assert.deepEqual(page.texts(), ["Look at @src/app.js", "Answer 2"]);
  assert.deepEqual(
    page.requests[1].messages.slice(1),
    page.requests[0].messages.slice(1),
  );
  assert.match(lastText(page.requests[1]), /const app = 1;/);
});

test("Try again and Edit use the mode the message was sent in", async (t) => {
  const page = await open(t, { state: { active: "src/app.js" } });
  await page.app.run(
    'sendPrompt("Fix this", { mode: "agent", items: [], images: [] })',
  );
  assert.equal(page.app.state.mode, "chat");
  page.act(page.$(".msg.ai"), "retry");
  await page.idle();
  const modes = () =>
    page.plain(page.calls("runAgentTask").map(([, { mode }]) => mode));
  assert.deepEqual(modes(), ["agent", "agent"]);

  page.act(page.$(".msg.user"), "edit");
  assert.equal(
    page.$("#chatMode").value,
    "agent",
    "it can be seen and changed",
  );
  page.click("#cancelEdit");
  assert.equal(page.$("#chatMode").value, "chat");
  page.act(page.$(".msg.user"), "edit");
  await page.send("Fix that");
  assert.deepEqual(modes(), ["agent", "agent", "agent"]);
  assert.equal(page.$("#chatMode").value, "chat");
  assert.equal(page.requests.length, 0);

  // /review only talks, also in edit mode.
  page.app.run('chatSetMode("edit")');
  await page.send("/review");
  page.act(page.$(".msg.ai.last"), "retry");
  await page.idle();
  page.act(page.$$(".msg.user").at(-1), "edit");
  await page.send("Review it again");
  assert.equal(page.requests.length, 3);
  assert.equal(page.calls("editFileWithAI").length, 0);
  assert.equal(page.app.state.mode, "edit");
});

test("a mode picked while editing a message is the one that is used", async (t) => {
  const page = await open(t);
  await page.app.run(
    'sendPrompt("Fix this", { mode: "agent", items: [], images: [] })',
  );
  page.act(page.$(".msg.user"), "edit");
  page.$("#chatMode").value = "plan";
  page
    .$("#chatMode")
    .dispatchEvent(new page.window.Event("change", { bubbles: true }));
  await page.send("Plan this");
  assert.equal(page.calls("runAgentTask").at(-1)[1].mode, "plan");
  assert.equal(page.app.state.mode, "plan");
});

test("a failed second try gives the first answer back", async (t) => {
  const page = await open(t, {
    answer: (_body, n) => (n === 1 ? streamResponse(["Good"]) : failure()),
  });
  await page.send("Hello");
  page.act(page.$(".msg.ai"), "retry");
  await page.idle();
  assert.deepEqual(page.texts(), ["Hello", "Good"]);
  assert.match(page.$(".chat-error").textContent, /Bad model/);
});

test("Edit puts a message back and replaces what came after it", async (t) => {
  const page = await open(t);
  await page.send("First @src/app.js");
  await page.send("Second");
  page.type("#prompt", "half a thought");
  page.act(page.$$(".msg.user")[0], "edit");
  assert.equal(page.$("#prompt").value, "First @src/app.js");
  assert.ok(!page.$("#chatEditing").classList.contains("hidden"));
  assert.equal(page.session().messages.length, 4, "nothing is removed yet");

  page.click("#cancelEdit");
  assert.equal(page.$("#prompt").value, "half a thought");
  page.act(page.$$(".msg.user")[0], "edit");
  await page.send("First, better");
  assert.deepEqual(page.texts(), ["First, better", "Fine answer"]);
  assert.equal(page.$("#prompt").value, "half a thought");
  assert.ok(page.$("#chatEditing").classList.contains("hidden"));
});

test("Branch copies the chat up to a message and leaves the old one", async (t) => {
  const page = await open(t);
  await page.send("First");
  await page.send("Second");
  const before = page.plain(page.session());
  page.act(page.$$(".msg.ai")[0], "branch");
  assert.notEqual(page.session().id, before.id);
  assert.deepEqual(page.texts(), ["First", "Fine answer"]);
  assert.equal(page.$$(".msg").length, 2);
  await page.send("Other way");
  const old = page.app.state.sessions.find(({ id }) => id === before.id);
  assert.deepEqual(page.plain(old), before);
});

/* ---------- streaming ---------- */
test("a reply is drawn while it arrives, with closed reasoning", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answer: (_b, _n, init) => slow.respond(init) });
  page.type("#prompt", "Go");
  page.click("#sendPrompt");
  slow.think("Let me see");
  slow.send("One\n\n");
  await page.until(() => /One/.test(page.shown()));
  const [first] = page.$(".msg.ai .md").children;
  slow.send("**Two**");
  await page.until(() => page.$(".msg.ai strong"));
  assert.ok(page.$(".msg.ai .md").children[0] === first, "not drawn again");
  assert.equal(page.$(".chat-think").open, false);
  assert.equal(page.$(".chat-thought").textContent, "Let me see");
  slow.end();
  await page.idle();
  assert.equal(page.session().messages[1].reasoning, "Let me see");
  assert.equal(page.$$(".msg.ai").length, 1);
  assert.equal(page.$("#chatStatus").textContent, "The answer is ready");
});

test("many small pieces are drawn once per frame", async (t) => {
  const page = await open(t);
  const draws = page.app.run(`(() => {
    const reply = startReply();
    let draws = 0;
    const { draw } = reply;
    const real = requestAnimationFrame;
    requestAnimationFrame = (run) => { draws += 1; return real(run); };
    for (let i = 0; i < 50; i += 1) reply.text("word ");
    requestAnimationFrame = real;
    globalThis.reply = reply;
    return draws;
  })()`);
  assert.equal(draws, 1);
  page.window.reply.finish();
  assert.equal(page.session().messages[0].content, "word ".repeat(50));
});

test("Stop keeps what had arrived, marked, also after a reload", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answer: (_b, _n, init) => slow.respond(init) });
  page.type("#prompt", "Go");
  page.click("#sendPrompt");
  slow.send("Half an ans");
  await page.until(() => /Half an ans/.test(page.shown()));
  page.click("#stopBtn");
  await page.idle();
  assert.equal(page.session().messages[1].content, "Half an ans");
  assert.match(page.$(".msg.ai .chat-notes").textContent, /Stopped/);
  assert.equal(page.$$(".chat-error").length, 0);
  page.app.save(true);
  const saved = JSON.parse(page.window.localStorage["forgepilot-local-v2"]);
  const later = await open(t, { state: saved });
  assert.match(later.$(".msg.ai").textContent, /Half an ans.*Stopped/s);
});

test("an error is shown with Try again and is not the model's words", async (t) => {
  const page = await open(t, {
    state: { settings: { fallback: "stop" } },
    answer: (_body, n) => (n === 1 ? failure() : streamResponse(["Now yes"])),
  });
  await page.send("Hello");
  assert.match(page.$(".chat-error").textContent, /Bad model/);
  assert.equal(page.session().messages.length, 1);
  assert.equal(page.$$(".chat-error button").length, 1);
  page.click(".chat-error button");
  await page.idle();
  assert.equal(page.$$(".chat-error").length, 0);
  assert.deepEqual(
    page.requests[1].messages.slice(1).map(({ content }) => content),
    ["Hello"],
  );
  assert.equal(page.session().messages[1].content, "Now yes");
});

test("a reply that breaks off keeps its text", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answer: (_b, _n, init) => slow.respond(init) });
  page.type("#prompt", "Go");
  page.click("#sendPrompt");
  slow.send("The start");
  await page.until(() => /The start/.test(page.shown()));
  slow.fail();
  await page.idle();
  assert.equal(page.session().messages[1].content, "The start");
  assert.match(page.$(".msg.ai .chat-notes").textContent, /Cut off/);
  assert.ok(page.$(".chat-error"));
});

test("scrolling follows the text only from the bottom", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answer: (_b, _n, init) => slow.respond(init) });
  const box = page.$("#messages");
  box.clientHeight = 100;
  box.scrollHeight = 500;
  page.type("#prompt", "Go");
  page.click("#sendPrompt");
  slow.send("One");
  await page.until(() => /One/.test(page.shown()));
  assert.equal(box.scrollTop, 500);
  assert.ok(page.$("#latestBtn").classList.contains("hidden"));
  box.scrollTop = 50;
  box.dispatchEvent(new page.window.Event("scroll"));
  assert.ok(!page.$("#latestBtn").classList.contains("hidden"));
  slow.send(" two");
  await page.until(() => /One two/.test(page.shown()));
  assert.equal(box.scrollTop, 50);
  page.click("#latestBtn");
  assert.equal(box.scrollTop, 500);
  slow.end();
  await page.idle();
});

test("tool lines show their state and result", async (t) => {
  const page = await open(t, { state: { mode: "agent" } });
  let release;
  page.window.agentWork = async ({ reply }) => {
    reply.tool({ id: "1", title: "Read src/app.js", state: "running" });
    reply.tool({ id: "1", state: "done", detail: "<b>1 line</b>" });
    reply.tool({ id: "2", title: "Delete it", state: "denied" });
    reply.note("Changed nothing");
    await new Promise((resolve) => (release = resolve));
    reply.fail("It broke", "So far", {
      cost: 0.5,
      model: "maker/m",
      tools: [{ id: "1", title: "Read src/app.js", state: "done" }],
    });
  };
  page.type("#prompt", "Do it");
  page.click("#sendPrompt");
  await page.until(() => page.$(".chat-step.denied"));
  const line = page.$("details.chat-step");
  assert.equal(line.open, false);
  assert.match(line.textContent, /Read src\/app\.js.*Done/);
  assert.equal(line.querySelector("pre").textContent, "<b>1 line</b>");
  assert.match(page.$(".chat-step.denied").textContent, /Not allowed/);
  release();
  await page.idle();
  assert.equal(page.session().cost, 0.5);
  assert.equal(page.$$(".chat-step").length, 1);
  assert.match(page.$(".msg.ai").textContent, /So far.*Changed nothing/s);
  assert.match(page.$(".chat-error").textContent, /It broke/);
});

/* ---------- sending ---------- */
test("two pages, the second chosen: the second is attached", async (t) => {
  const page = await open(t, {
    state: {
      docs: [
        { url: "https://docs.test/guide", title: "Guide", content: "FIRST" },
        { url: "https://docs.test/guide/api", title: "API", content: "SECOND" },
      ],
    },
  });
  page.$("#prompt").focus();
  page.type("#prompt", "Read @api");
  assert.equal(page.$$("#slashMenu button").length, 1);
  page.press("#prompt", "Enter");
  assert.equal(page.$("#prompt").value, "Read @https://docs.test/guide/api ");
  assert.ok(page.$("#slashMenu").classList.contains("hidden"));
  page.click("#sendPrompt");
  await page.idle();
  assert.match(lastText(page.requests[0]), /SECOND/);
  assert.doesNotMatch(lastText(page.requests[0]), /FIRST/);
});

test("files, pages and pictures reach every mode", async (t) => {
  const picture = "data:image/png;base64,AAAA";
  for (const mode of ["chat", "plan", "agent", "edit"]) {
    const page = await open(t, {
      state: {
        mode,
        active: "src/app.js",
        ctx: ["@src/other.js"],
        docs: [{ url: "https://docs.test/a", content: "PAGE TEXT" }],
      },
    });
    assert.match(page.$("#ctxChips").textContent, /src\/other\.js/);
    page.app.run(
      `sendPrompt("Use @https://docs.test/a", { images: ["${picture}"] })`,
    );
    await page.idle();
    const content = {
      chat: () => lastText(page.requests[0]),
      plan: () => page.calls("runAgentTask")[0][1].content,
      agent: () => page.calls("runAgentTask")[0][1].content,
      edit: () => page.calls("editFileWithAI")[0][2],
    }[mode]();
    const text = content.find((part) => part.type === "text").text;
    assert.match(text, /const other = 2;/, mode);
    assert.match(text, /PAGE TEXT/, mode);
    assert.match(text, /Use @https:\/\/docs\.test\/a$/, mode);
    assert.equal(content.at(-1).image_url.url, picture, mode);
    assert.equal(page.$("#ctxChips").textContent, "", mode);
    if (mode === "plan" || mode === "agent")
      assert.equal(page.calls("runAgentTask")[0][1].mode, mode);
    if (mode === "edit")
      assert.equal(page.calls("editFileWithAI")[0][1], "src/app.js");
    const [sent] = page.session().messages;
    assert.deepEqual(page.plain(sent.ctx), [
      "@src/other.js",
      "@https://docs.test/a",
    ]);
    assert.equal(sent.images.length, 1);
  }
});

test("what was attached before stays available, as it is now", async (t) => {
  const page = await open(t);
  await page.send("Look at @src/app.js");
  assert.doesNotMatch(lastText(page.requests[0]), /Earlier attached/);
  page.window.next = { ...files, "src/app.js": "const app = 'newer';\n" };
  page.app.run("setFiles(next)");
  await page.send("And @src/other.js?");
  const second = lastText(page.requests[1]);
  assert.match(second, /Earlier attached[^]*newer[^]*const other = 2/);
  assert.equal(second.split("newer").length, 2, "once");
  await page.send("Compare it with @src/app.js");
  const third = lastText(page.requests[2]);
  assert.equal(third.split("newer").length, 2, "once, though attached twice");
  assert.match(third, /Earlier attached[^]*const other = 2/);
  assert.deepEqual(page.plain(page.session().messages[4].ctx), ["@src/app.js"]);

  // A file that is gone is left out without a word.
  page.app.run("setFiles({})");
  await page.send("Still there?");
  assert.equal(lastText(page.requests[3]), "Still there?");
  assert.equal(page.$$(".chat-notice").length, 0);
});

test("earlier attachments: the last 6 messages, a quarter of the room", async (t) => {
  const long = "word ".repeat(12000);
  const ctx = (name) => ({ ctx: [`@${name}`] });
  const page = await open(t, {
    state: {
      files: { ...files, "long.txt": `${long}\n`.repeat(9), "old.txt": "OLD" },
      settings: { contextSize: 20000, maxTokens: 1000 },
      sessions: [
        session("s1", [
          user("1", ctx("old.txt")),
          user("2", ctx("src/app.js")),
          ...["3", "4", "5"].map((text) => user(text)),
          user("6", { images: ["data:image/png;base64,AA"] }),
          user("7", ctx("long.txt")),
          assistant("Fine"),
        ]),
      ],
      sessionId: "s1",
    },
  });
  await page.send("Next");
  const text = lastText(page.requests[0]);
  assert.equal(typeof text, "string", "pictures are not sent again");
  assert.match(text, /const app = 1/);
  assert.doesNotMatch(text, /OLD/);
  const { room } = page.app.run('({ room: contextBudget("auto") })');
  page.window.sent = text;
  assert.ok(page.app.run("estimateTokens(sent)") <= room / 4 + 50);
});

test("an edit gets only what is attached to it", async (t) => {
  const page = await open(t, { state: { active: "src/app.js" } });
  await page.send("Look at @src/other.js");
  await page.app.run('sendPrompt("Shout", { mode: "edit" })');
  assert.equal(page.calls("editFileWithAI")[0][2], "Shout");
  await page.app.run('sendPrompt("Go on", { mode: "agent" })');
  assert.match(
    page.calls("runAgentTask")[0][1].content,
    /Earlier attached[^]*const other = 2/,
  );
});

test("a name that fits nothing is told, an @ in code is left alone", async (t) => {
  const page = await open(t);
  await page.send("See @nowhere.js and `@media` and\n```css\n@import x;\n```");
  const notice = page.$(".chat-notice").textContent;
  assert.match(notice, /nowhere\.js/);
  assert.doesNotMatch(notice, /media|import/);
  await page.send("Again");
  assert.doesNotMatch(JSON.stringify(page.requests[1]), /No file or page/);
});

test("the fallback model: by itself, on request, or not at all", async (t) => {
  const state = { selectedModel: "a/one", fallbackModel: "b/two" };
  const answer = ({ model }) =>
    model === "a/one" ? failure() : streamResponse(["Second"]);
  const models = (page) => page.requests.map(({ model }) => model);

  const auto = await open(t, {
    state: { ...state, settings: { fallback: "auto-fallback" } },
    answer,
  });
  await auto.send("Hello");
  assert.deepEqual(models(auto), ["a/one", "b/two"]);
  assert.match(auto.$(".chat-notice").textContent, /a\/one.*b\/two/);
  assert.equal(auto.session().messages[1].content, "Second");
  assert.equal(auto.session().messages[1].model, "b/two");
  assert.match(auto.$(".msg.ai .chat-row").textContent, /b\/two/);

  const asks = await open(t, { state, answer });
  await asks.send("Hello");
  assert.deepEqual(models(asks), ["a/one"]);
  asks.click(asks.$$(".chat-error button")[1]);
  await asks.idle();
  assert.deepEqual(models(asks), ["a/one", "b/two"]);
  assert.equal(asks.session().messages.length, 2);

  const once = await open(t, {
    state: { ...state, settings: { fallback: "auto-fallback" } },
    answer: () => failure(),
  });
  await once.send("Hello");
  assert.deepEqual(models(once), ["a/one", "b/two"]);
  assert.equal(once.session().messages.length, 1);
});

test("without a key the error leads to Models", async (t) => {
  const page = await open(t, { seed: { "forgepilot-local-v2-key": "" } });
  await page.send("Hello");
  assert.match(page.$(".chat-error").textContent, /OpenRouter key/);
  page.click(page.$$(".chat-error button")[1]);
  assert.ok(!page.$("#modelsView").classList.contains("hidden"));
  assert.ok(page.$("#assistantPanel").classList.contains("collapsed"));
});

test("cost and model are kept, and the limit stops the next message", async (t) => {
  const page = await open(t, {
    state: { settings: { spendLimit: 0.5 }, selectedModel: "a/one" },
    answer: () =>
      streamResponse(["Yes"], {
        usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.75 },
      }),
  });
  await page.send("Hello");
  assert.equal(page.session().cost, 0.75);
  assert.match(page.$(".msg.ai .chat-row").textContent, /a\/one, \$0\.7500/);
  await page.send("More");
  assert.equal(page.requests.length, 1);
  assert.equal(page.$("#prompt").value, "More");
  assert.match(page.$(".chat-notice").textContent, /limit of \$0\.5000/);
  page.click(".chat-notice button");
  assert.ok(!page.$("#settingsView").classList.contains("hidden"));
});

test("sending while something runs keeps the text", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, { answer: (_b, _n, init) => slow.respond(init) });
  page.type("#prompt", "First");
  page.click("#sendPrompt");
  page.type("#prompt", "Second");
  page.click("#sendPrompt");
  page.type("#mainPrompt", "Third");
  page.click("#sendMain");
  assert.equal(page.$("#prompt").value, "Second");
  assert.equal(page.$("#mainPrompt").value, "Third");
  assert.match(page.$("#toast").textContent, /still running/);
  slow.send("Done");
  slow.end();
  await page.idle();
  assert.deepEqual(page.texts(), ["First", "Done"]);
});

test("a reply lands in the chat it was started in", async (t) => {
  const slow = slowAnswer();
  const page = await open(t, {
    state: {
      sessions: [session("a", [user("Old A")]), session("b", [user("Old B")])],
      sessionId: "a",
    },
    answer: (_b, _n, init) => slow.respond(init),
  });
  page.type("#prompt", "For A");
  page.click("#sendPrompt");
  slow.send("Answer ");
  await page.until(() => /Answer/.test(page.shown()));
  page.click(
    page
      .$$(".chat-session-open")
      .find((button) => /^b/.test(button.textContent)),
  );
  assert.match(page.shown(), /Old B/);
  assert.doesNotMatch(page.shown(), /Answer/);
  page.app.run("newChat()");
  slow.send("for A");
  slow.end();
  await page.idle();
  assert.deepEqual(page.texts("a"), ["Old A", "For A", "Answer for A"]);
  assert.deepEqual(page.texts("b"), ["Old B"]);
  assert.equal(page.session().messages.length, 0);
  page.click("#toast button");
  assert.match(page.shown(), /Answer for A/);
});

test("a fallback answer lands in its own chat too", async (t) => {
  const waits = [];
  const page = await open(t, {
    state: {
      ...{ selectedModel: "a/one", fallbackModel: "b/two" },
      settings: { fallback: "auto-fallback" },
      sessions: [session("a", [user("A")]), session("b", [user("B")])],
      sessionId: "a",
    },
    answer: ({ model }) =>
      model === "a/one"
        ? new Promise((resolve) => waits.push(() => resolve(failure())))
        : streamResponse(["Late"]),
  });
  page.type("#prompt", "Hi");
  page.click("#sendPrompt");
  await page.until(() => waits.length);
  page.app.run('openChat("b")');
  waits[0]();
  await page.idle();
  assert.equal(page.session().messages.length, 1);
  page.app.run('openChat("a")');
  assert.match(page.shown(), /Late/);
});

test("deleting a chat stops its reply, and Undo brings it back", async (t) => {
  const slow = slowAnswer();
  let aborted = false;
  const page = await open(t, {
    state: {
      sessions: [session("a", [user("Old A")]), session("b", [user("Old B")])],
      sessionId: "a",
    },
    answer: (_b, _n, init) => {
      init.signal.addEventListener("abort", () => (aborted = true));
      return slow.respond(init);
    },
  });
  const other = page.plain(page.app.state.sessions[1]);
  page.type("#prompt", "Go");
  page.click("#sendPrompt");
  slow.send("Partly");
  await page.until(() => /Partly/.test(page.shown()));
  page.click("#assistantMore");
  page.sheet("Delete");
  await page.idle();
  assert.ok(aborted);
  assert.deepEqual(page.plain(page.app.state.sessions), [other]);
  page.click("#toast button");
  assert.match(page.shown(), /Partly/);
  assert.equal(page.session().id, "a");
  assert.equal(page.app.state.sessions.length, 2);
});

test("a new main model sets the provider of the chat back to auto", async (t) => {
  const page = await open(t, {
    state: { localModel: "tiny", selectedModel: "maker/main" },
  });
  page.$("#chatProvider").value = "ollama";
  page
    .$("#chatProvider")
    .dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.match(page.$("#assistantSub").textContent, /tiny/);
  page.app.run("chatFollowMainModel()");
  assert.equal(page.$("#chatProvider").value, "auto");
  assert.match(page.$("#assistantSub").textContent, /maker\/main/);
});

/* ---------- the message box ---------- */
test("Enter sends on a computer and makes a new line on a phone", async (t) => {
  const page = await open(t);
  page.type("#prompt", "One");
  assert.ok(page.press("#prompt", "Enter", { shiftKey: true }));
  assert.ok(page.press("#prompt", "Enter", { isComposing: true }));
  assert.ok(page.press("#prompt", "Enter", { keyCode: 229 }));
  assert.equal(page.requests.length, 0);
  assert.ok(!page.press("#prompt", "Enter"));
  await page.idle();
  assert.equal(page.requests.length, 1);

  const phone = await open(t, { media: { "(pointer: coarse)": true } });
  phone.type("#prompt", "One");
  assert.ok(phone.press("#prompt", "Enter"));
  assert.equal(phone.app.running.task, null);
  assert.ok(!phone.press("#prompt", "Enter", { ctrlKey: true }));
  await phone.idle();
  assert.equal(phone.requests.length, 1);
});

test("a draft survives a reload", async (t) => {
  const page = await open(t);
  page.type("#prompt", "Not sent yet");
  assert.equal(page.window.localStorage["forgepilot-draft"], "Not sent yet");
  const later = await open(t, { seed: { "forgepilot-draft": "Not sent yet" } });
  assert.equal(later.$("#prompt").value, "Not sent yet");
  await later.send("Not sent yet");
  assert.equal(later.window.localStorage.getItem("forgepilot-draft"), null);
});

test("commands: only at the start, run instead of sent, keep the text", async (t) => {
  const page = await open(t, {
    state: {
      active: "src/app.js",
      prompts: [
        { name: "Tidy up", prompt: "Tidy {{{ input }}} well", description: "" },
      ],
      sessions: [session("a", [user("Old")])],
      sessionId: "a",
    },
  });
  const labels = () =>
    page.$$("#slashMenu button").map((button) => button.textContent);
  page.type("#prompt", "see /re");
  assert.deepEqual(labels(), []);
  page.type("#prompt", "/re");
  assert.match(labels().join(), /^\/review/);

  // Picked with text after it: the text stays as the argument.
  page.type("#prompt", "/pl add a menu");
  page.$("#prompt").setSelectionRange(3, 3);
  page
    .$("#prompt")
    .dispatchEvent(new page.window.InputEvent("input", { bubbles: true }));
  page.press("#prompt", "Tab");
  assert.equal(page.app.state.mode, "plan");
  assert.equal(page.$("#prompt").value, "add a menu");
  page.app.run('chatSetMode("chat")');

  await page.send("/new");
  assert.equal(page.requests.length, 0);
  assert.equal(page.session().messages.length, 0);
  assert.equal(page.$("#prompt").value, "");

  await page.send("/review only the names");
  assert.match(lastText(page.requests[0]), /const app = 1;/);
  assert.match(lastText(page.requests[0]), /Review src\/app\.js/);
  assert.match(lastText(page.requests[0]), /only the names$/);

  // The file that /review attached still goes along, before the message.
  const typed = (request) =>
    lastText(request).replace(/^Earlier attached[^]*?```\n[^]*?```\n\n/, "");
  await page.send("/tidy-up my $& files");
  assert.equal(typed(page.requests[1]), "Tidy my $& files well");
  await page.send("/usr/bin is missing");
  assert.equal(typed(page.requests[2]), "/usr/bin is missing");
  await page.send("/help");
  assert.equal(page.requests.length, 3);
  assert.match(page.$$(".chat-notice").at(-1).textContent, /\/tidy-up/);
});

test("/test attaches the open file in every mode and never edits it", async (t) => {
  for (const mode of ["chat", "agent", "edit"]) {
    const page = await open(t, { state: { mode, active: "src/app.js" } });
    await page.send("/test");
    const content =
      mode === "agent"
        ? page.calls("runAgentTask")[0][1].content
        : lastText(page.requests[0]);
    assert.match(content, /const app = 1;/, mode);
    assert.match(content, /Write tests for src\/app\.js/, mode);
  }
});

test("the @ menu works with keys and with a tap", async (t) => {
  const page = await open(t);
  page.type("#prompt", "In @");
  const labels = page.$$("#slashMenu button").map((b) => b.textContent);
  assert.ok(labels.some((label) => label.startsWith("@code")));
  assert.ok(labels.includes("src/app.js"));
  page.press("#prompt", "Escape");
  assert.ok(page.$("#slashMenu").classList.contains("hidden"));
  page.type("#prompt", "In @.js");
  page.type("#prompt", "In @src");
  page.press("#prompt", "ArrowDown");
  assert.equal(page.$("#slashMenu .active").textContent, "src/other.js");
  page.press("#prompt", "ArrowDown");
  page.press("#prompt", "ArrowUp");
  page.press("#prompt", "Enter");
  assert.equal(page.$("#prompt").value, "In @src/other.js ");
  assert.equal(page.requests.length, 0);
  page.type("#prompt", "@app");
  page.click("#slashMenu button");
  assert.equal(page.$("#prompt").value, "@src/app.js ");
});

test("other parts can put text into the box at the caret", async (t) => {
  const page = await open(t);
  page.type("#prompt", "Explain please");
  page.$("#prompt").setSelectionRange(7, 7);
  page.app.run('insertIntoPrompt("@src/app.js")');
  assert.equal(page.$("#prompt").value, "Explain @src/app.js please");
  page.app.run('insertIntoPrompt("/tidy ")');
  assert.equal(page.$("#prompt").value, "/tidy Explain @src/app.js please");
});

/** Picture decoding for a page: every file is `width` by `height`. */
function fakeImages(page, { width, height, opaque = true, png = 300000 }) {
  const { window } = page;
  window.Image = class {
    set src(url) {
      setTimeout(() => {
        if (width) {
          Object.assign(this, { naturalWidth: width, naturalHeight: height });
          this.onload();
        } else this.onerror();
      });
      this.url = url;
    }
  };
  const drawn = [];
  window.HTMLCanvasElement.prototype.getContext = () => ({
    drawImage: (_image, _x, _y, w, h) => drawn.push([w, h]),
    getImageData: () => ({ data: [0, 0, 0, opaque ? 255 : 0] }),
  });
  window.HTMLCanvasElement.prototype.toDataURL = (type, quality) =>
    `data:${type};base64,${quality ?? ""}${"A".repeat(type === "image/png" ? png : 10)}`;
  return drawn;
}
const picture = (type = "image/png") => new File(["x"], "shot.png", { type });

test("pictures: made smaller, shown, removable, 6 at most, sent", async (t) => {
  const page = await open(t, {
    state: {
      selectedModel: "a/one",
      models: [{ id: "a/one", name: "One", input_modalities: ["text"] }],
    },
  });
  const drawn = fakeImages(page, { width: 3136, height: 1000 });
  const paste = (files, text = "") => {
    const event = new page.window.Event("paste", {
      bubbles: true,
      cancelable: true,
    });
    event.clipboardData = { files, getData: () => text };
    page.$("#prompt").dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(paste([picture()], "a\tb"), false, "table cells paste as text");
  assert.equal(paste([picture(), picture("image/jpeg")]), true);
  await page.until(() => page.$$("#chatThumbs img").length === 2);
  assert.deepEqual(drawn, [
    [1568, 500],
    [1568, 500],
  ]);
  assert.match(page.$("#chatThumbs img").src, /^data:image\/jpeg;base64,0\.85/);
  assert.match(page.$("#visionWarning").textContent, /One cannot see pictures/);
  page.click("#chatThumbs button");
  assert.equal(page.$$("#chatThumbs img").length, 1);

  const drop = new page.window.Event("drop", {
    bubbles: true,
    cancelable: true,
  });
  drop.dataTransfer = {
    files: [...Array(7).fill(picture()), new File(["x"], "a.txt")],
  };
  page.$("#composer").dispatchEvent(drop);
  const imported = () =>
    page.plain(
      page.calls("openImport").map(([, list]) => list.map((f) => f.name)),
    );
  assert.deepEqual(imported(), [["a.txt"]]);
  await page.until(() => /6 pictures/.test(page.$("#toast").textContent));
  assert.equal(page.$$("#chatThumbs img").length, 6);
  assert.ok(page.window.objectUrls.every(({ revoked }) => revoked));

  // Some systems add the name of a copied file as text.
  const notes = new File(["x"], "notes.md");
  assert.equal(paste([notes], "notes.md"), true);
  assert.equal(paste([notes], "a\tb"), false);
  assert.deepEqual(imported(), [["a.txt"], ["notes.md"]]);

  page.click("#sendPrompt");
  await page.idle();
  const content = lastText(page.requests[0]);
  assert.equal(content.filter(({ type }) => type === "image_url").length, 6);
  assert.equal(page.$$("#chatThumbs img").length, 0);
  assert.equal(page.$$(".msg.user img").length, 6);
});

test("small or see-through pictures stay PNG, broken ones are told", async (t) => {
  const page = await open(t);
  fakeImages(page, { width: 20, height: 20, opaque: false });
  await page.app.run("chatAddImages")([picture()]);
  fakeImages(page, { width: 20, height: 20, png: 50 });
  await page.app.run("chatAddImages")([picture()]);
  for (const image of page.$$("#chatThumbs img"))
    assert.match(image.src, /^data:image\/png/);
  fakeImages(page, { width: 0 });
  await page.app.run("chatAddImages")([picture()]);
  assert.equal(page.$$("#chatThumbs img").length, 2);
  assert.match(page.$("#toast").textContent, /could not be opened/);
});

test("the attach button adds the open file as a chip", async (t) => {
  const page = await open(t, { state: { active: "src/app.js" } });
  page.click("#attachBtn");
  page.sheet("Open file");
  page.click("#attachBtn");
  page.sheet("Open file");
  assert.equal(page.$$("#ctxChips button").length, 1);
  page.click("#attachBtn");
  page.sheet("Another file or saved page");
  assert.ok(page.$$("#slashMenu button").length > 2);
  page.click("#ctxChips button");
  assert.equal(page.$$("#ctxChips button").length, 0);
});

test("the selected text is attached, and again on Try again", async (t) => {
  const page = await open(t);
  page.window.selection = { path: "src/app.js", text: "app = 1" };
  await page.send("Why @selection");
  page.window.selection = null;
  page.act(page.$(".msg.ai"), "retry");
  await page.idle();
  for (const request of page.requests)
    assert.match(lastText(request), /Selected text[^]*app = 1/);
});

test("the meter counts, and a full chat can go on from a summary", async (t) => {
  const page = await open(t, {
    state: {
      settings: { contextSize: 3000, maxTokens: 500 },
      sessions: [session("Long", [user("x".repeat(6800)), assistant("Noted")])],
    },
    answer: () => streamResponse(["The summary"]),
  });
  assert.match(page.$("#chatMeterText").textContent, /^About \S+ of 2\.0k$/);
  assert.ok(!page.$("#shortenBtn").classList.contains("hidden"));
  page.click("#shortenBtn");
  await page.idle();
  assert.equal(page.app.state.sessions.length, 2);
  assert.match(page.shown(), /The summary/);
  assert.doesNotMatch(page.shown(), /xxx/);
  assert.ok(page.$("#shortenBtn").classList.contains("hidden"));
  await page.send("Go on");
  assert.match(JSON.stringify(page.requests[1]), /The summary/);
});

/* ---------- speaking ---------- */
test("dictation goes in at the caret and never replaces typed text", async (t) => {
  let voice;
  class SpeechRecognition {
    start() {
      voice = this;
    }
    stop() {
      this.stopped = true;
    }
  }
  const page = await open(t, { globals: { SpeechRecognition } });
  const say = (...words) =>
    voice.onresult({
      results: words.map((transcript) => [{ transcript }]),
    });
  assert.ok(!page.$("#micBtn").classList.contains("hidden"));
  page.type("#prompt", "Hello world");
  page.$("#prompt").setSelectionRange(5, 5);
  page.click("#micBtn");
  assert.equal(page.$("#micBtn").getAttribute("aria-pressed"), "true");
  say("big");
  say("big", " blue");
  assert.equal(page.$("#prompt").value, "Hello big blue world");
  page.type("#prompt", "Hello big blue world, typed");
  assert.ok(voice.stopped);
  say("late words");
  assert.equal(page.$("#prompt").value, "Hello big blue world, typed");
});

test("no microphone button where speech is not supported", async (t) => {
  const page = await open(t);
  assert.ok(page.$("#micBtn").classList.contains("hidden"));
});

/* ---------- chats, sharing, the home screen ---------- */
test("the list of chats: groups, search, open, rename", async (t) => {
  const page = await open(t, {
    state: {
      sessions: [
        session("Menu work", [user("Make a menu")], { cost: 0.25 }),
        session("Older", [user("Fix the footer")], {
          updatedAt: Date.now() - 3 * 86400000,
        }),
      ],
    },
  });
  const list = page.$("#chatSessions");
  assert.match(
    list.textContent,
    /Today.*Menu work.*\$0\.2500.*Earlier.*Older/s,
  );
  page.type("#chatSearch", "footer");
  assert.equal(page.$$(".chat-session").length, 1);
  page.click(".chat-session-open");
  assert.match(page.shown(), /Fix the footer/);
  page.click(".chat-session .chat-icon");
  page.sheet("Rename");
  page.type("dialog input", "Footer");
  page.click("dialog .primary");
  await page.until(() => /Footer/.test(list.textContent));
  assert.equal(page.$("#assistantTitle").textContent, "Footer");
  page.type("#chatSearch", "zzz");
  assert.match(list.textContent, /No chat has these words/);
});

test("a cancelled share saves nothing, no share support saves a file", async (t) => {
  const page = await open(t, {
    state: { sessions: [session("My chat: 1", [user("Hello")])] },
  });
  const { navigator, objectUrls } = page.window;
  navigator.canShare = () => true;
  navigator.share = async () => {
    throw new DOMException("No", "AbortError");
  };
  await page.app.run("shareChat()");
  assert.equal(objectUrls.length, 0);
  assert.ok(!page.$("#toast").classList.contains("show"));
  navigator.canShare = undefined;
  await page.app.run("shareChat()");
  assert.equal(objectUrls[0].blob.name, "My-chat-1.md");
  assert.match(await objectUrls[0].blob.text(), /Hello/);
});

test("the home screen: mode, provider, suggested model, sending", async (t) => {
  const page = await open(t, {
    state: {
      provider: "ollama",
      models: [{ id: "maker/large", name: "Large", context_length: 1e6 }],
    },
  });
  page.click('#chatView [data-mode="agent"]');
  assert.equal(page.app.state.mode, "agent");
  assert.equal(page.$("#chatMode").value, "agent");
  page.type("#mainPrompt", "a big job");
  await page.until(() => /Large/.test(page.$("#autoAnalysis").textContent));
  page.click("#useSuggested");
  assert.equal(page.app.state.selectedModel, "maker/large");
  assert.equal(page.app.state.provider, "openrouter");
  assert.ok(page.$("input[name=provider][value=openrouter]").checked);
  page.click("input[name=provider][value=ollama]");
  assert.equal(page.app.state.provider, "ollama");
  page.click("#sendMain");
  await page.idle();
  assert.equal(page.$("#mainPrompt").value, "");
  assert.match(page.shown(), /a big job.*Agent done/s);
  await page.until(() => page.$("#chatSuggest").classList.contains("hidden"));
  page.click('[data-quick="preview"]');
  assert.equal(page.calls("openPreview").length, 1);
});

test("the panel: open on wide screens, a sheet with two heights on phones", async (t) => {
  const wide = { "(min-width: 1100px)": true };
  const isOpen = (page) =>
    !page.$("#assistantPanel").classList.contains("collapsed");
  const page = await open(t, { media: wide });
  assert.ok(isOpen(page));
  page.click("#closeAssistant");
  assert.ok(!isOpen(page));
  assert.ok(page.$("#assistantPanel").hasAttribute("inert"));
  assert.equal(page.window.localStorage["forgepilot-assistant"], "closed");

  const phone = await open(t, { media: { "(max-width: 760px)": true } });
  const isTall = () => phone.$("#assistantPanel").classList.contains("tall");
  const drag = (by) => {
    const touch = (type, y) => {
      const touches = [{ clientX: 0, clientY: y }];
      const event = new phone.window.TouchEvent(type, {
        ...{ bubbles: true, touches: type === "touchend" ? [] : touches },
        changedTouches: touches,
      });
      phone.$("#assistantTitle").dispatchEvent(event);
    };
    touch("touchstart", 300);
    touch("touchmove", 300 + by);
    touch("touchend", 300 + by);
  };
  assert.ok(!isOpen(phone));
  phone.app.run("newChat()");
  assert.ok(isOpen(phone));
  phone.click("#assistantHandle");
  assert.ok(isTall());
  drag(100);
  assert.ok(isOpen(phone) && !isTall());
  drag(-100);
  assert.ok(isTall());
  drag(300);
  assert.ok(!isOpen(phone));
});
