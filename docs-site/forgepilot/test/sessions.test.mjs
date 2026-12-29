import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addCheckpoint,
  appendMessage,
  checkpointChanges,
  checkpointFiles,
  currentSession,
  deleteSession,
  modelMessages,
  newSession,
  pruneSessions,
  renameSession,
  replaceLastMessage,
  restoreCheckpoint,
  searchSessions,
  sessionMarkdown,
  switchSession,
  titleFrom,
  truncateFrom,
} from "../src/core/sessions.mjs";

const DAY = 86400000;
const blank = () => ({
  mode: "chat",
  sessions: [],
  sessionId: null,
  checkpoints: [],
  files: { "a.js": "1" },
  active: "a.js",
  openTabs: ["a.js"],
});
const freeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
};
const say = (state, role, content, at = 1, extra = {}) =>
  freeze(appendMessage(state, { role, content, at, ...extra }));
const chat = (state, id, text, at) =>
  say(freeze(newSession(state, { id, now: at })), "user", text, at);

test("a new session is added, and an empty current one is reused", () => {
  const start = freeze(blank());
  const one = freeze(newSession(start, { id: "s1", now: 5 }));
  assert.equal(start.sessions.length, 0);
  assert.deepEqual(currentSession(one), {
    id: "s1",
    title: "New chat",
    createdAt: 5,
    updatedAt: 5,
    mode: "chat",
    messages: [],
    cost: 0,
  });
  const same = newSession(one, { id: "s2", now: 6 });
  assert.equal(same.sessions.length, 1);
  assert.equal(same.sessionId, "s1");
  const two = newSession(say(one, "user", "hi"), { id: "s2", now: 6 });
  assert.equal(two.sessions.length, 2);
  assert.equal(two.sessionId, "s2");
});

test("message content is stored exactly as given", () => {
  const html = "<main><button>Run</button></main>\r\n  <b>&amp;</b> ";
  const state = say(blank(), "user", html, 9);
  assert.equal(currentSession(state).messages[0].content, html);
  assert.equal(currentSession(state).updatedAt, 9);
});

test("append names the chat once, adds up cost and caps at 200", () => {
  let state = say(blank(), "user", "Fix the parser");
  assert.equal(currentSession(state).title, "Fix the parser");
  state = freeze(renameSession(state, state.sessionId, "Mine"));
  for (let i = 0; i < 210; i++)
    state = say(state, "assistant", `m${i}`, i, { cost: 0.5 });
  const session = currentSession(state);
  assert.equal(session.title, "Mine");
  assert.equal(session.messages.length, 200);
  assert.equal(session.messages.at(-1).content, "m209");
  assert.equal(session.cost, 105);
});

test("replacing the last message never lowers the money spent", () => {
  let state = say(say(blank(), "user", "q"), "assistant", "a");
  state = freeze(
    replaceLastMessage(state, { role: "assistant", content: "b", cost: 2 }),
  );
  state = freeze(
    replaceLastMessage(state, { role: "assistant", content: "c", cost: 2 }),
  );
  const session = currentSession(state);
  assert.deepEqual(
    session.messages.map((m) => m.content),
    ["q", "c"],
  );
  assert.equal(session.cost, 2);
  const cut = truncateFrom(state, 1);
  assert.equal(currentSession(cut).messages.length, 1);
  assert.equal(currentSession(cut).cost, 2);
  assert.equal(currentSession(truncateFrom(state, -1)).messages.length, 2);
});

test("rename, switch and delete; delete falls to the next newest", () => {
  let state = chat(blank(), "old", "one", 10);
  state = chat(state, "newest", "two", 30);
  state = chat(state, "mid", "three", 20);
  assert.equal(switchSession(state, "old").sessionId, "old");
  assert.equal(switchSession(state, "nope").sessionId, "mid");
  assert.equal(
    currentSession(renameSession(state, "mid", "  X\ny ")).title,
    "X y",
  );
  assert.equal(currentSession(renameSession(state, "mid", " ")).title, "three");
  state = freeze(deleteSession(state, "mid"));
  assert.equal(state.sessionId, "newest");
  state = freeze(deleteSession(state, "old"));
  assert.equal(state.sessionId, "newest");
  state = freeze(deleteSession(state, "newest"));
  assert.equal(state.sessionId, null);
  assert.equal(currentSession(state), null);
});

test("search finds text in titles and messages, newest first", () => {
  let state = chat(blank(), "a", "Parser bug", 10);
  state = say(state, "assistant", `${"x ".repeat(200)}the NEEDLE here`, 11);
  state = chat(state, "b", "needle work", 20);
  const hits = searchSessions(state, " needle ");
  assert.deepEqual(
    hits.map((h) => h.id),
    ["b", "a"],
  );
  assert.match(hits[1].snippet, /NEEDLE here/);
  assert.ok(hits[1].snippet.length < 160);
  assert.deepEqual(Object.keys(hits[0]).sort(), [
    "id",
    "snippet",
    "title",
    "updatedAt",
  ]);
  assert.equal(searchSessions(state, "").length, 2);
  assert.equal(searchSessions(state, ".*").length, 0);
});

test("titles: first line, no markdown, 48 characters on a word boundary", () => {
  assert.equal(titleFrom("\n## **Fix** the `parser`\nmore"), "Fix the parser");
  assert.equal(titleFrom("- [ ] see [docs](https://x.y)"), "see docs");
  assert.equal(titleFrom("```js\nlet my_file_name;\n```"), "let my_file_name;");
  assert.equal(titleFrom("2 * 3 * 4"), "2 * 3 * 4");
  assert.equal(titleFrom("  \n "), "New chat");
  const long = titleFrom(
    "please refactor the authentication module so it is ok",
  );
  assert.equal(long, "please refactor the authentication module so it…");
  assert.equal([...long].length, 48);
  assert.equal([...titleFrom("\u{1f600}".repeat(90))].length, 48);
});

test("sharing and the API see only the conversation text", () => {
  let state = say(blank(), "user", "Hello **x**", 1, { ctx: ["a.js"] });
  state = say(state, "tool", "SECRET-TOOL", 2);
  state = say(state, "assistant", "", 3, { tools: [{ name: "read_file" }] });
  state = say(state, "assistant", "Hi", 4, {
    reasoning: "THOUGHT",
    model: "m/1",
    tools: [{ name: "read_file" }],
  });
  const session = currentSession(state);
  assert.deepEqual(modelMessages(session), [
    { role: "user", content: "Hello **x**" },
    { role: "assistant", content: "Hi" },
  ]);
  const md = sessionMarkdown(session);
  assert.match(md, /^# Hello x\n/);
  assert.match(md, /Hello \*\*x\*\*/);
  assert.doesNotMatch(md, /SECRET-TOOL|THOUGHT/);
});

test("pruning follows the retention setting and keeps the open chat", () => {
  let state = chat(blank(), "ancient", "a", DAY);
  state = chat(state, "recent", "b", 80 * DAY);
  state = chat(state, "open", "c", 2 * DAY);
  const ids = (retention) =>
    pruneSessions(state, retention, 100 * DAY)
      .sessions.map((s) => s.id)
      .sort();
  assert.deepEqual(ids("forever"), ["ancient", "open", "recent"]);
  assert.deepEqual(ids("30 days"), ["open", "recent"]);
  assert.deepEqual(ids("session"), ["open"]);
  assert.equal(ids("nonsense").length, 3);
});

test("checkpoints rebuild every version, keep 20 and stay small", () => {
  const big = "x".repeat(100000);
  let state = freeze({ ...blank(), files: { big, n: "0", gone: "g" } });
  const versions = [];
  for (let i = 0; i < 25; i++) {
    const files = { big, n: String(i), ...(i % 3 ? { gone: "g" } : {}) };
    versions.push(files);
    const next = { files, label: `v${i}`, now: i, id: `c${i}` };
    state = freeze(addCheckpoint(state, next));
    state = freeze(addCheckpoint(state, { ...next, id: "dup" }));
  }
  assert.equal(state.checkpoints.length, 20);
  assert.ok(JSON.stringify(state.checkpoints).length < 110000);
  assert.equal(checkpointFiles(state, "c4"), null);
  for (let i = 5; i < 25; i++)
    assert.deepEqual(checkpointFiles(state, `c${i}`), versions[i]);
});

test("restore saves the present first, even when the target drops out", () => {
  let state = freeze(blank());
  for (let i = 0; i < 20; i++)
    state = freeze(
      addCheckpoint(state, {
        files: { "b.js": String(i) },
        label: "x",
        now: i,
        id: `c${i}`,
      }),
    );
  assert.deepEqual(checkpointChanges(state, "c0"), [
    { path: "a.js", status: "added" },
    { path: "b.js", status: "deleted" },
  ]);
  const back = restoreCheckpoint(state, "c0", { now: 50, newId: "r" });
  assert.deepEqual(back.files, { "b.js": "0" });
  assert.equal(back.active, "b.js");
  assert.deepEqual(back.openTabs, []);
  assert.equal(back.checkpoints.at(-1).label, "Before restore");
  assert.deepEqual(checkpointFiles(back, "r"), { "a.js": "1" });
  assert.deepEqual(checkpointChanges(back, "c19"), [
    { path: "b.js", status: "modified" },
  ]);
  assert.equal(restoreCheckpoint(state, "zzz", { now: 1, newId: "q" }), state);
  assert.deepEqual(checkpointChanges(state, "zzz"), []);
});

test("hostile path names in checkpoints are only strings", () => {
  const files = JSON.parse('{"__proto__":"p","constructor":"c"}');
  const state = addCheckpoint(blank(), { files, label: "h", now: 1, id: "h" });
  const back = checkpointFiles(state, "h");
  assert.deepEqual(Object.entries(back), Object.entries(files));
  assert.equal(Object.getPrototypeOf(back), Object.prototype);
});
