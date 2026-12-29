import assert from "node:assert/strict";
import { request } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";
import { startServer } from "./browser/serve.mjs";

async function start(t) {
  const server = await startServer();
  t.after(() => server.close());
  return server;
}
const ask = (server, body) =>
  fetch(`${server.url}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify(body),
  });
const events = (text) =>
  text
    .split("\n\n")
    .filter(Boolean)
    .map((line) => line.replace(/^data: /, ""));

test("serves the shipped page, added pages, and nothing outside", async (t) => {
  const server = await start(t);
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const page = await fetch(`${server.url}/forgepilot-local/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  assert.match(await page.text(), /ForgePilot/);

  server.pages.set("/host.html", "<p>host</p>");
  const host = await fetch(`${server.url}/host.html`);
  assert.equal(await host.text(), "<p>host</p>");

  for (const path of ["/nope", "/..%2f..%2fREADME.md", "/%", "/%00"]) {
    const status = await new Promise((resolve, reject) =>
      request(server.url + path, (r) => (r.resume(), resolve(r.statusCode)))
        .on("error", reject)
        .end(),
    );
    assert.equal(status, 404, path);
  }
});

test("logs every request, also a WebSocket handshake", async (t) => {
  const server = await start(t);
  await fetch(`${server.url}/leak?a=1`);
  await new Promise((resolve, reject) => {
    const socket = connect(new URL(server.url).port, "127.0.0.1", () =>
      socket.write(
        "GET /leak?ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      ),
    );
    socket.on("error", reject);
    socket.once("data", () => (socket.destroy(), resolve()));
  });
  assert.deepEqual(
    server.requests.map((entry) => entry.url),
    ["/leak?a=1", "/leak?ws"],
  );
});

test("streams scripted replies in order", async (t) => {
  const server = await start(t);
  const call = {
    id: "c1",
    type: "function",
    function: { name: "read_file", arguments: '{"path":"src/app.js"}' },
  };
  server.replies.push("Hello from the fake model", { tool_calls: [call] });

  const first = await ask(server, { model: "m", stream: true });
  assert.match(first.headers.get("content-type"), /^text\/event-stream/);
  const list = events(await first.text());
  assert.equal(list.pop(), "[DONE]");
  const deltas = list.map((item) => JSON.parse(item).choices[0].delta);
  assert.ok(deltas.length > 2, "comes in several pieces");
  assert.equal(
    deltas.map((delta) => delta.content ?? "").join(""),
    "Hello from the fake model",
  );
  assert.deepEqual(JSON.parse(server.requests[0].body).model, "m");

  const second = events(await (await ask(server, { stream: true })).text());
  second.pop();
  const parts = second
    .map((item) => JSON.parse(item).choices[0])
    .flatMap((choice) => choice.delta.tool_calls ?? []);
  assert.equal(parts[0].function.name, "read_file");
  assert.equal(
    parts.map((part) => part.function.arguments).join(""),
    call.function.arguments,
  );
  assert.equal(
    JSON.parse(second.at(-1)).choices[0].finish_reason,
    "tool_calls",
  );
});

test("answers without streaming, with errors, and when unscripted", async (t) => {
  const server = await start(t);
  server.replies.push("plain", { status: 429, error: "slow down" });
  const plain = await (await ask(server, {})).json();
  assert.equal(plain.choices[0].message.content, "plain");
  const limited = await ask(server, { stream: true });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.message, "slow down");
  assert.equal((await ask(server, {})).status, 500);
});

test("holds back the rest of a reply until its gate opens", async (t) => {
  const server = await start(t);
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  server.replies.push({ content: "first", gate, rest: " second" });
  const reply = await ask(server, { stream: true });
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /"first"/);

  let arrived = false;
  let text = "";
  const end = (async () => {
    for (let part; !(part = await reader.read()).done; arrived = true)
      text += part.value;
  })();
  await (await fetch(`${server.url}/v1/models`)).text();
  assert.equal(arrived, false, "a whole other request fits in between");
  open();
  await end;
  assert.match(text, /" second"/);
  assert.match(text, /\[DONE\]/);
});

test("lists models and allows other origins", async (t) => {
  const server = await start(t);
  const tags = await fetch(`${server.url}/api/tags`);
  assert.equal(tags.headers.get("access-control-allow-origin"), "*");
  const name = (await tags.json()).models[0].name;
  const models = await (await fetch(`${server.url}/v1/models`)).json();
  assert.equal(models.data[0].id, name);
  const preflight = await fetch(`${server.url}/v1/chat/completions`, {
    method: "OPTIONS",
    headers: { "access-control-request-headers": "authorization,x-title" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-headers"),
    "authorization,x-title",
  );
});
