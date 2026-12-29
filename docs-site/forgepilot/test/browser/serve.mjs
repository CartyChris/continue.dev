// The server of the browser tests: docs-site/public, pages a test adds, and a
// fake OpenAI-compatible model that answers with what the test queued.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../public", import.meta.url));
const MODEL = "fake-coder:latest";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const pieces = (text) => text.match(/[\s\S]{1,8}/g) ?? [];

function sendJson(response, status, value) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function sendReply(response, reply, stream) {
  if (reply === undefined) reply = { status: 500, error: "No reply queued" };
  if (typeof reply === "string") reply = { content: reply };
  const { status, error, content = "", tool_calls, usage } = reply;
  const { gate, rest = "" } = reply;
  if (status) return sendJson(response, status, { error: { message: error } });
  const finish_reason = tool_calls ? "tool_calls" : "stop";
  if (!stream) {
    await gate;
    const message = { role: "assistant", content: content + rest, tool_calls };
    sendJson(response, 200, { choices: [{ message, finish_reason }], usage });
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta, rest) =>
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, ...rest }] })}\n\n`,
    );
  for (const piece of pieces(content)) send({ content: piece });
  if (gate) await gate;
  for (const piece of pieces(rest)) send({ content: piece });
  (tool_calls ?? []).forEach((call, index) => {
    const { name, arguments: args } = call.function;
    const start = { ...call, index, function: { name, arguments: "" } };
    send({ tool_calls: [start] });
    for (const piece of pieces(args))
      send({ tool_calls: [{ index, function: { arguments: piece } }] });
  });
  send({}, { finish_reason });
  if (usage)
    response.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
  response.end("data: [DONE]\n\n");
}

/**
 * `pages` maps a path to HTML. `replies` is the model's queue: a string, a
 * message ({ content, tool_calls, usage }) or a failure ({ status, error }).
 * A message with a `gate`, a promise, sends its `rest` when that resolves.
 * `requests` logs everything that arrived.
 */
export async function startServer() {
  const pages = new Map();
  const replies = [];
  const requests = [];
  const server = createServer(async (request, response) => {
    const entry = { method: request.method, url: request.url, body: "" };
    requests.push(entry);
    response.setHeader("access-control-allow-origin", "*");
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers":
          request.headers["access-control-request-headers"] ?? "*",
      });
      response.end();
      return;
    }
    try {
      for await (const chunk of request.setEncoding("utf8"))
        entry.body += chunk;
      const path = decodeURIComponent(request.url.replace(/\?.*$/, ""));
      if (path === "/v1/chat/completions") {
        const { stream } = JSON.parse(entry.body);
        await sendReply(response, replies.shift(), stream);
      } else if (path === "/api/tags") {
        sendJson(response, 200, { models: [{ name: MODEL }] });
      } else if (path === "/v1/models") {
        sendJson(response, 200, { data: [{ id: MODEL }] });
      } else if (path === "/favicon.ico") {
        response.writeHead(204).end();
      } else {
        const file = join(
          ROOT,
          path.endsWith("/") ? `${path}index.html` : path,
        );
        if (!file.startsWith(ROOT + sep)) throw new Error("outside");
        const content = pages.get(path) ?? (await readFile(file));
        const type = TYPES[extname(file)] ?? "application/octet-stream";
        response.writeHead(200, { "content-type": type }).end(content);
      }
    } catch {
      response.writeHead(404).end("Not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    pages,
    replies,
    requests,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
