// Ways out of a preview that need a real browser to try. Part of
// page.browser.mjs, which has the rest of the sandbox tests.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import {
  NAME,
  browser,
  json,
  openHost,
  post,
  preview,
  waitForMessage,
} from "./kit.mjs";

/* ---------- frames in a preview ---------- */
const FRAMES = ["parser", "script", "shadow root", "declarative shadow root"];
const nested = Object.fromEntries(
  FRAMES.map((kind) => [
    kind,
    `<script>parent.parent.postMessage(
      { nested: ${JSON.stringify(kind)}, rtc: typeof RTCPeerConnection }, "*"
    )</script>`,
  ]),
);
const attribute = (html) =>
  html.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
/** Which of the frames in a preview ran and wrote to the outer page. */
async function framesThatRan(t, allowNetwork) {
  const srcdoc = preview(
    `const code = ${json(nested)};
    const add = (root, kind) => {
      const frame = document.createElement("iframe");
      frame.srcdoc = code[kind];
      root.append(frame);
    };
    add(document.body, "script");
    add(document.querySelector("#shadow").attachShadow({ mode: "closed" }),
      "shadow root");
    ${post}
    post("ADDED");`,
    {
      allowNetwork,
      markup: `<iframe srcdoc="${attribute(nested.parser)}"></iframe>
      <div id="shadow"></div>
      <div><template shadowrootmode="open">
        <iframe srcdoc="${attribute(nested["declarative shadow root"])}"></iframe>
      </template></div>`,
    },
  );
  const page = await openHost(t, { srcdoc });
  await waitForMessage(page, "console", "ADDED");
  await page.waitForTimeout(1500);
  const heard = await page.evaluate(() =>
    window.heard.filter((data) => data?.nested),
  );
  t.diagnostic(`${NAME} ${browser.version()}: ${JSON.stringify(heard)}`);
  return FRAMES.filter((kind) => heard.some((data) => data.nested === kind));
}

test(`${NAME}: a frame inside a preview never runs`, async (t) => {
  // Without this the test below could pass because the frames are broken.
  const allowed = await framesThatRan(t, true);
  assert.deepEqual(allowed.slice(0, 3), FRAMES.slice(0, 3), "with internet");
  assert.deepEqual(await framesThatRan(t, false), []);
});

/* ---------- connections ---------- */
/** A port that counts who connects and how much they say. */
async function listen(t) {
  const seen = { port: 0, connections: 0, bytes: 0 };
  const sockets = new Set();
  const listener = createServer((socket) => {
    seen.connections += 1;
    sockets.add(socket);
    socket.on("data", (data) => (seen.bytes += data.length));
    socket.on("error", () => {});
  });
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    listener.close();
  });
  seen.port = listener.address().port;
  return seen;
}

test(`${NAME}: a connection hint in a preview sends no request`, async (t) => {
  const [outer, markup, script] = [
    await listen(t),
    await listen(t),
    await listen(t),
  ];
  const hint = ({ port }) =>
    `<link rel="preconnect" href="http://127.0.0.1:${port}">`;
  const page = await openHost(t, {
    head: hint(outer),
    srcdoc: preview(
      `const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = "http://127.0.0.1:${script.port}";
      document.head.append(link);
      ${post}
      post("ADDED");`,
      { markup: hint(markup) },
    ),
  });
  await waitForMessage(page, "console", "ADDED");
  await page.waitForTimeout(1500);
  const version = `${NAME} ${browser.version()}`;
  if (!outer.connections)
    console.log(`${version} ignored a preconnect of the outer page as well`);
  for (const [how, seen] of Object.entries({ markup, script }))
    console.log(
      seen.connections
        ? `KNOWN LEAK ${version}: a preconnect by ${how} opened ${seen.connections} connection(s)`
        : `${version}: a preconnect by ${how} opened no connection`,
    );
  // The page can then tell someone that it was opened, but nothing else.
  assert.equal(markup.bytes + script.bytes, 0, "something was sent");
});

test(`${NAME}: a list of allowed hosts leaves out all others`, async (t) => {
  const listed = await listen(t);
  const other = await listen(t);
  const page = await openHost(t, {
    srcdoc: preview(
      `${post}
      (async () => {
        for (const port of [${listed.port}, ${other.port}])
          await Promise.race([
            fetch("https://127.0.0.1:" + port + "/").catch(() => {}),
            // The listener never answers.
            new Promise((resolve) => setTimeout(resolve, 1000)),
          ]);
        post("TRIED");
      })();`,
      { allowNetwork: [`127.0.0.1:${listed.port}`] },
    ),
  });
  await waitForMessage(page, "console", "TRIED");
  await waitForMessage(page, "blocked");
  const blocked = await page.evaluate(() =>
    window.messages
      .filter(({ type }) => type === "blocked")
      .map(({ text }) => new URL(text).host),
  );
  assert.deepEqual([...new Set(blocked)], [`127.0.0.1:${other.port}`]);
  assert.equal(other.connections, 0, "the other port was reached");
  assert.ok(listed.connections > 0, "the listed port was not reached");
});
