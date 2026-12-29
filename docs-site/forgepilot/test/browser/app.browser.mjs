// The shipped page doing its work: saving, chatting, the agent, edits, the
// preview and the editor. Part of page.browser.mjs.
import assert from "node:assert/strict";
import {
  asked,
  inDialog,
  openFile,
  openTree,
  pageTest,
  ready,
  saidInChat,
  send,
  server,
  showChat,
  toolCall,
  until,
} from "./kit.mjs";

const GREET =
  "export function greet(name) {\n  return `Welcome, ${name}!`;\n}\n";
const editor = (page) => page.inputValue("#editor");

/* ---------- saving ---------- */
/** What is in IndexedDB, or null while the page has not written there. */
const saved = (page) =>
  page.evaluate(async () => {
    if (localStorage.getItem("forgepilot-store") !== "idb") return null;
    const answer = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await answer(indexedDB.open("forgepilot-local"));
    try {
      const store = db.transaction("kv").objectStore("kv");
      return JSON.parse((await answer(store.get("state"))) ?? "null");
    } finally {
      db.close();
    }
  });
const untilSaved = (page, what, check) =>
  until(`IndexedDB holds ${what}`, async () => {
    const state = await saved(page);
    return state && check(state);
  });
const reload = async (page) => {
  await page.reload();
  await ready(page);
};

pageTest("an edit is there after a reload", async (open) => {
  const page = await open();
  await openFile(page, "src/greet.js");
  assert.equal(await editor(page), GREET);
  await page.fill("#editor", "// mine\n");
  await untilSaved(
    page,
    "the edit",
    ({ files }) => files["src/greet.js"] === "// mine\n",
  );
  const older = await page.evaluate(() =>
    localStorage.getItem("forgepilot-local-v2"),
  );
  assert.equal(older, null, "there is a second copy in localStorage");

  await reload(page);
  await openFile(page, "src/greet.js");
  assert.equal(await editor(page), "// mine\n");
});

pageTest("a deleted sample file stays deleted", async (open) => {
  const page = await open();
  const row = (path) => page.locator(`#fileTree [data-file="${path}"]`);
  await openTree(page);
  await page.click('#fileTree [data-more="README.md"]');
  await inDialog(page, "Delete").click();
  await until("the row is gone", async () => !(await row("README.md").count()));
  await untilSaved(page, "one file less", ({ files }) => !files["README.md"]);

  await reload(page);
  assert.equal(await row("README.md").count(), 0);
  assert.equal(await row("index.html").count(), 1);
});

pageTest("only one of two tabs saves", async (open) => {
  const one = await open();
  assert.ok(
    await one.evaluate(() => Boolean(navigator.locks?.request)),
    "this browser has no navigator.locks here, so the page cannot tell",
  );
  const holds = (text) => (state) => state.files["src/greet.js"] === text;
  const notice = (page, pattern) =>
    until(`a notice like ${pattern}`, async () =>
      pattern.test(await page.locator("#toast").textContent()),
    );
  await openFile(one, "src/greet.js");
  await one.fill("#editor", "// one\n");
  await untilSaved(one, "the first tab's edit", holds("// one\n"));

  const two = await open({ beside: one });
  await notice(two, /another tab/);
  await openFile(two, "src/greet.js");
  await two.fill("#editor", "// two\n");
  // Saving waits a quarter of a second for more typing.
  await two.waitForTimeout(1000);
  assert.ok(holds("// one\n")(await saved(two)), "the second tab saved");

  const loaded = two.waitForEvent("load");
  await two.locator("#toast button").click();
  await loaded;
  await ready(two);
  await openFile(two, "src/greet.js");
  assert.equal(await editor(two), "// one\n");
  await two.fill("#editor", "// two again\n");
  await untilSaved(two, "the second tab's edit", holds("// two again\n"));
  await notice(one, /another tab/);
});

/* ---------- talking to a model ---------- */
const never = new Promise(() => {});

pageTest("an answer shows up while it is written", async (open) => {
  const page = await open();
  let finish;
  const gate = new Promise((resolve) => (finish = resolve));
  server.replies.push({
    content: "Hello from ",
    gate,
    rest: "the **fake** model.",
  });
  await send(page, "Say hello");
  const early = await saidInChat(page, /Hello from/);
  assert.doesNotMatch(early, /fake/);
  assert.ok(await page.locator("#stopBtn").isVisible(), "there is no Stop");

  finish();
  await saidInChat(page, /Hello from the fake model\./);
  assert.equal(await page.locator("#messages strong").innerText(), "fake");
  await page.locator("#stopBtn").waitFor({ state: "hidden" });
  assert.equal(await page.inputValue("#prompt"), "");
  const [request, ...more] = asked();
  assert.equal(more.length, 0);
  assert.equal(request.model, "test");
  assert.equal(request.stream, true);
  assert.deepEqual(request.messages.at(-1), {
    role: "user",
    content: "Say hello",
  });
});

pageTest("Stop keeps what was written", async (open) => {
  const page = await open();
  server.replies.push({ content: "Half an answer", gate: never });
  await send(page, "Talk for a long time");
  await saidInChat(page, /Half an answer/);
  await page.click("#stopBtn");
  await page.locator("#stopBtn").waitFor({ state: "hidden" });
  await saidInChat(page, /Half an answer[^]*Stopped/);
  await untilSaved(page, "the half answer", ({ sessions }) => {
    const last = sessions[0]?.messages.at(-1);
    return last?.role === "assistant" && last.content === "Half an answer";
  });
});

pageTest("a reload in the middle keeps the half answer", async (open) => {
  const page = await open();
  server.replies.push({ content: "Half an answer", gate: never });
  await send(page, "Talk for a long time");
  await saidInChat(page, /Half an answer/);
  await untilSaved(page, "the half answer", ({ sessions }) => {
    const last = sessions[0]?.messages.at(-1);
    return last?.live && last.content === "Half an answer";
  });

  await reload(page);
  await showChat(page);
  // Firefox ends the request before the page goes away, which counts as lost.
  await saidInChat(page, /Half an answer[^]*(Interrupted|Cut off)/);
  server.replies.push("The whole answer");
  await page
    .locator("#messages")
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  const text = await saidInChat(page, /The whole answer/);
  assert.doesNotMatch(text, /Half an answer/);
});

pageTest("the agent reads, asks, edits and tests; Undo works", async (open) => {
  const old = "return `Welcome, ${name}!`;";
  const text = 'return "Welcome, " + name + "!";';
  const path = "src/greet.js";
  const page = await open({
    state: {
      mode: "agent",
      active: path,
      settings: {
        writes: true,
        toolPolicy: { read: "auto", write: "ask", run: "auto" },
      },
    },
  });
  server.replies.push(
    toolCall("read_file", { path }),
    toolCall("edit_file", { path, edits: [{ old_text: old, new_text: text }] }),
    toolCall("run_js", { path: "src/greet.test.js" }),
    "It is changed and the tests pass.",
  );
  await send(page, "Do not use a template string");
  const allow = inDialog(page, "Allow");
  await allow.waitFor();
  assert.equal(await editor(page), GREET, "changed before the answer");
  await allow.click();
  await saidInChat(page, /It is changed and the tests pass\./);
  assert.equal(await editor(page), GREET.replace(old, text));

  const results = asked()
    .at(-1)
    .messages.filter(({ role }) => role === "tool")
    .map(({ content }) => content);
  assert.equal(results.length, 3);
  assert.ok(results[0].includes(old), results[0]);
  assert.match(results[2], /1 passed, 0 failed/);

  await page
    .locator("#messages")
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await until("the file is back", async () => (await editor(page)) === GREET);
});

pageTest("Edit mode proposes a file, Apply puts it in", async (open) => {
  const next = GREET.replace("Welcome", "Hi");
  const page = await open({ state: { mode: "edit", active: "src/greet.js" } });
  server.replies.push(`Here it is:\n\n\`\`\`js\n${next}\`\`\`\n`);
  await send(page, "Greet with Hi");
  await page.locator("#acceptDiff").waitFor();
  assert.equal(await editor(page), GREET, "changed before Apply");
  await page.click("#acceptDiff");
  await until("the file is new", async () => (await editor(page)) === next);

  const [request, ...more] = asked();
  assert.equal(more.length, 0);
  const user = request.messages.at(-1).content;
  assert.match(request.messages[0].content, /complete/i);
  for (const part of ["Greet with Hi", "src/greet.js", GREET])
    assert.ok(user.includes(part), `the request leaves out ${part}`);
  assert.match(user, /reply with the complete new text/i);
});

/* ---------- the preview ---------- */
pageTest("the preview runs the page in a closed frame", async (open) => {
  const page = await open();
  await openFile(page, "src/app.js");
  const code = await editor(page);
  await page.fill("#editor", `${code}console.log("seen by the app", 6 * 7);\n`);
  await openFile(page, "index.html");
  await page.click("#previewBtn");
  await page
    .frameLocator("#wsPreview iframe")
    .getByText("Welcome, builder!")
    .waitFor();

  const frame = page.locator("#wsPreview iframe");
  const sandbox = (await frame.getAttribute("sandbox")).split(/\s+/);
  assert.ok(sandbox.includes("allow-scripts"));
  assert.ok(!sandbox.includes("allow-same-origin"), sandbox.join(" "));
  // WebKit also reports the blocked reach as an error of the page.
  page.expectedErrors = /Blocked a frame at .* from accessing a frame/;
  const inside = await frame.evaluate((node) => node.contentDocument);
  assert.equal(inside, null, "the page can reach into the preview");

  await page
    .locator("#wsPreview")
    .getByRole("button", { name: /^Console/ })
    .click();
  await until("the console shows the line", async () =>
    /seen by the app 42/.test(await page.locator("#wsConsole").innerText()),
  );
});

/* ---------- the editor ---------- */
const LINES = Array.from({ length: 59 }, (_, i) => {
  const kinds = [
    `const value${i} = ${i}; // plain`,
    `\t\tif (ready) {\treturn "tabs\tin\tbetween"; }`,
    `// long ${"words that go on and on ".repeat(12)}`,
    `const long = "${"x".repeat(300)}";`,
    `const faces = "👩‍💻 👍🏽 🇩🇪 é 漢字 مرحبا"; // ${i}`,
    "",
  ];
  return kinds[i % kinds.length];
});
for (const width of [390, 1280])
  for (const wrap of [false, true])
    pageTest(
      `colours lie on the text, ${wrap ? "" : "not "}wrapped, ${width}px`,
      async (open) => {
        const page = await open({ width, state: { settings: { wrap } } });
        await showChat(page, false);
        await openFile(page, "src/app.js");
        await page.fill("#editor", LINES.join("\n"));
        await page.locator("#editor").press("End");
        await page.keyboard.press("Enter");
        await page.keyboard.insertText('\tconst last = "👋";');
        assert.equal((await editor(page)).split("\n").length, 60);

        const measure = () =>
          page.evaluate(async () => {
            const frame = () => new Promise(requestAnimationFrame);
            await frame();
            await frame();
            const area = document.querySelector("#editor");
            const layer = document.querySelector("#editorHl");
            const [a, b] = [area, layer].map((n) => n.getBoundingClientRect());
            return {
              text: layer.textContent.length >= area.value.length - 60,
              scrolled: area.scrollTop,
              high: [area.scrollHeight, layer.scrollHeight],
              top: [a.top - area.scrollTop, b.top],
              left: [a.left - area.scrollLeft, b.left],
            };
          });
        const isSame = (when, found) => {
          for (const side of ["high", "top", "left"]) {
            const [area, layer] = found[side];
            assert.ok(
              Math.abs(area - layer) <= 1,
              `${when}, ${side}: the text has ${area}, the colours ${layer}`,
            );
          }
          assert.ok(found.text, "the colours leave out some of the text");
        };
        await page.locator("#editor").evaluate((area) => area.scrollTo(0, 0));
        const start = await measure();
        isSame("at the start", start);
        await page
          .locator("#editor")
          .evaluate((area) => area.scrollTo(area.scrollWidth, 1e6));
        const end = await measure();
        assert.ok(end.scrolled > 100, `only scrolled ${end.scrolled}px`);
        isSame("at the end", end);
        assert.deepEqual(end.high, start.high);
      },
    );
