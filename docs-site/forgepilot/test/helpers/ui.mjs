// Boots the interface from the sources (not from the shipped page).
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildHtml } from "../../build.mjs";
import { bootApp } from "./boot.mjs";

// Goes in just before the page starts, so a test can read and set what the
// page holds. The shipped page has no such door.
const hook = `globalThis.__app = {
  get state() { return state; },
  set state(next) { state = next; },
  get key() { return sessionKey; },
  store, running, render, save,
  run: (code) => eval(code),
};
`;
const start = "globalThis.forgepilotReady = boot();";

const source = fileURLToPath(new URL("../../src", import.meta.url));

/**
 * bootUi({ parts: ["20", "22"], stubs: "function x() {}", state, fetch, ... })
 * With FORGEPILOT_PARTS=1 only 05, the named parts and 90 are built, plus the
 * stubs, so a part can be tested while the others are being written. Without
 * it the whole interface is built and parts/stubs are ignored.
 * `state` is merged over a fresh state before the page starts.
 */
export async function bootUi({
  parts,
  stubs = "",
  state,
  seed,
  ...options
} = {}) {
  let html;
  if (process.env.FORGEPILOT_PARTS === "1" && parts) {
    const dir = mkdtempSync(join(tmpdir(), "forgepilot-"));
    try {
      cpSync(source, dir, { recursive: true });
      const wanted = new Set(["05", "90", ...parts]);
      for (const name of readdirSync(join(dir, "ui")))
        if (!wanted.has(name.slice(0, 2))) rmSync(join(dir, "ui", name));
      writeFileSync(join(dir, "ui", "06-stubs.js"), `${stubs}\n`);
      html = buildHtml(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else html = buildHtml(source);
  if (!html.includes(start)) throw new Error("The boot line has changed.");
  html = html.replace(start, () => hook + start);
  const localStorage = { "forgepilot-welcomed": "1", ...seed };
  if (state)
    localStorage["forgepilot-local-v2"] = JSON.stringify({
      version: 3,
      ...state,
    });
  const page = await bootApp({
    html,
    localStorage,
    ...options,
    globals: { __forgepilotStrict: true, ...options.globals },
  });
  await page.window.forgepilotReady;
  await page.tick();
  page.app = page.window.__app;
  return page;
}

/** A fetch answer that streams text the way OpenAI-compatible servers do. */
export function streamResponse(
  chunks,
  { usage, toolCalls, status = 200 } = {},
) {
  const events = chunks.map((content) => ({
    choices: [{ delta: { content } }],
  }));
  if (toolCalls)
    events.push({
      choices: [
        {
          delta: {
            tool_calls: toolCalls.map(([name, args], index) => ({
              index,
              id: `call_${name}_${index}`,
              function: { name, arguments: JSON.stringify(args) },
            })),
          },
          finish_reason: "tool_calls",
        },
      ],
    });
  if (usage) events.push({ choices: [], usage });
  const text =
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") +
    "data: [DONE]\n\n";
  return new Response(text, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}
/** An answer whose text the test sends piece by piece. */
export function slowAnswer() {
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
export const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
