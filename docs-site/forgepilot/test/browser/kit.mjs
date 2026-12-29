// What the browser tests share: one browser, one server, and ways to open the
// page and to look at it. FORGEPILOT_BROWSER picks the browser, PLAYWRIGHT_DIR
// is the folder where Playwright was installed.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  PREVIEW_SANDBOX,
  buildPreview,
  readSandboxMessage,
} from "../../src/core/sandbox.mjs";
import { startServer } from "./serve.mjs";

export const NAME = process.env.FORGEPILOT_BROWSER || "chromium";
export const TOKEN = "test-token";
export const KEY = "sk-or-secret";
export const SIZES = {
  360: { width: 360, height: 740 },
  390: { width: 390, height: 844 },
  768: { width: 768, height: 1024 },
  1280: { width: 1280, height: 800 },
};
const SHOTS = join(process.env.RUNNER_TEMP || tmpdir(), "shots");

export let browser;
export let server;

before(async () => {
  const require = createRequire(join(process.env.PLAYWRIGHT_DIR, "index.js"));
  mkdirSync(SHOTS, { recursive: true });
  server = await startServer();
  browser = await require("playwright")[NAME].launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/** For code inside a script element. */
export const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

/** Ask again and again until `check` gives something, for 10 seconds. */
export async function until(what, check) {
  const end = Date.now() + 10000;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`This never happened: ${what}`);
    await sleep(50);
  }
}

/** A picture for the shots folder. The log names those small enough to send. */
export async function shot(page, name) {
  const file = `${NAME}-${name}.png`;
  const options = { animations: "disabled" };
  await page.screenshot({ ...options, path: join(SHOTS, file) });
  const small = await page.screenshot({
    ...options,
    type: "jpeg",
    quality: 45,
  });
  if (small.length < 60 * 1024)
    console.log(`SHOT ${file}: ${Math.ceil(small.length / 1024)} KB as JPEG`);
}

/* ---------- a page full of secrets around one sandboxed frame ---------- */
/**
 * `window.messages` holds what readSandboxMessage lets through, `window.heard`
 * everything that was posted. `head` is extra HTML for the outer page.
 */
export async function openHost(
  t,
  { srcdoc, sandbox = PREVIEW_SANDBOX, policy = "", head = "" },
) {
  server.requests.length = 0;
  server.pages.set(
    "/host.html",
    `<!doctype html><meta charset="utf-8">
    ${policy && `<meta http-equiv="Content-Security-Policy" content="${policy}">`}
    ${head}
    <input id="openRouterKey" value="${KEY}">
    <script>
      window.secret = "window-secret";
      localStorage.setItem("key", "stored-secret");
      document.cookie = "key=cookie-secret";
      window.ticks = 0;
      setInterval(() => (window.ticks += 1), 50);
      window.messages = [];
      window.heard = [];
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", ${json(sandbox)});
      const read = ${readSandboxMessage};
      addEventListener("message", (event) => {
        window.heard.push(event.data);
        const message = read(event, frame.contentWindow, ${json(TOKEN)});
        if (message) window.messages.push(message);
      });
      frame.srcdoc = ${json(srcdoc)};
      document.body.append(frame);
    </script>`,
  );
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${server.url}/host.html`);
  return page;
}

/** The first message of a type whose text starts with `start`. */
export async function waitForMessage(page, type, start = "") {
  const found = await page.waitForFunction(
    ([type, start]) =>
      window.messages.find(
        (item) => item.type === type && (item.text ?? "").startsWith(start),
      ),
    [type, start],
    { timeout: 20000 },
  );
  return found.jsonValue();
}

/** The srcdoc of a preview: `script`, after `markup`. */
export const preview = (script, { markup = "", allowNetwork } = {}) =>
  buildPreview(
    { "index.html": `<body>${markup}<script>${script}</script></body>` },
    "index.html",
    { token: TOKEN, allowNetwork },
  ).html;
/** Gives a script in a preview post(text), which lands in window.messages. */
export const post = `const post = (text) => parent.postMessage(
  { forgepilot: ${json(TOKEN)}, type: "console", level: "log", text }, "*");`;

/* ---------- the shipped page ---------- */
export const ready = (page) =>
  page.evaluate(async () => {
    await globalThis.forgepilotReady;
  });

async function openApp(
  opened,
  { width = 1280, theme = "dark", state = {}, seed = {} },
) {
  const context = await browser.newContext({
    viewport: SIZES[width],
    isMobile: width < 1000,
    hasTouch: width < 1000,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(10000);
  const start = {
    "forgepilot-welcomed": "1",
    // Suggestions while typing would take the replies meant for the chat.
    "forgepilot-autocomplete": "off",
    "forgepilot-local-v2": JSON.stringify({
      version: 3,
      provider: "ollama",
      localModel: "test",
      ollamaUrl: `${server.url}/v1/chat/completions`,
      ...state,
      settings: { theme, ...state.settings },
    }),
    ...seed,
  };
  await context.addInitScript((start) => {
    // Also runs in the frames of previews, which have no storage.
    if (!location.protocol.startsWith("http")) return;
    if (localStorage.getItem("test-seeded")) return;
    localStorage.setItem("test-seeded", "1");
    for (const [key, value] of Object.entries(start))
      if (value !== null) localStorage.setItem(key, value);
  }, start);
  return addPage(opened, context);
}
async function addPage(opened, context) {
  const page = await context.newPage();
  opened.pages.push(page);
  page.on("pageerror", (error) => {
    if (!page.expectedErrors?.test(String(error)))
      opened.errors.push(String(error));
  });
  await page.goto(`${server.url}/forgepilot-local/`);
  await ready(page);
  return page;
}

/**
 * A test of the shipped page. `body` gets open(options), which answers a page
 * with its own storage, or open({ beside: page }) for a second tab. A failure
 * leaves pictures and what the page said last. Errors in the page fail it too.
 */
export const pageTest = (name, body) =>
  test(`${NAME}: ${name}`, { timeout: 90000 }, async (t) => {
    const opened = { pages: [], errors: [] };
    const { pages, errors } = opened;
    server.replies.length = 0;
    server.requests.length = 0;
    try {
      await body(
        ({ beside, ...options } = {}) =>
          beside ? addPage(opened, beside.context()) : openApp(opened, options),
        t,
      );
      if (errors.length) throw new Error(errors.join("\n"));
    } catch (error) {
      for (const [index, page] of pages.entries())
        await explain(t, page, `fail-${name}-${index + 1}`).catch(() => {});
      if (errors.length)
        t.diagnostic(`Errors in the page: ${errors.join("\n")}`);
      throw error;
    } finally {
      for (const context of new Set(pages.map((page) => page.context())))
        await context.close();
    }
  });
async function explain(t, page, name) {
  await shot(page, name.replace(/[^a-z0-9]+/gi, "-"));
  const said = await page.evaluate(() =>
    ["#toast", "#statusText", "#viewTitle", "dialog[open]", "#messages"].map(
      (selector) => {
        const text = document.querySelector(selector)?.textContent ?? "(none)";
        return `${selector}: ${text.replace(/\s+/g, " ").slice(-300)}`;
      },
    ),
  );
  t.diagnostic(`${page.url()}\n${said.join("\n")}`);
}

/* ---------- moving around in it ---------- */
export async function goTo(page, view) {
  const buttons = page.locator(`[data-view="${view}"]`);
  const visible = buttons.locator("visible=true");
  // On a phone some views are only in a menu.
  if (await visible.count()) await visible.first().click();
  else await buttons.first().evaluate((button) => button.click());
  await page.locator(`#${view}View`).waitFor();
}
export async function showChat(page, open = true) {
  const panel = page.locator("#assistantPanel");
  if ((await panel.isVisible()) === open) return;
  await page.click(open ? "#toggleAssistant" : "#closeAssistant");
  await panel.waitFor({ state: open ? "visible" : "hidden" });
}
export async function openTree(page) {
  await goTo(page, "workspace");
  const drawer = page.locator("#wsFilesOpen");
  if (await drawer.isVisible()) await drawer.click();
}
export async function openFile(page, path) {
  await openTree(page);
  await page.locator(`#fileTree [data-file="${path}"]`).first().click();
  await page.locator("#editor").waitFor();
}
export async function send(page, text) {
  await showChat(page);
  await page.fill("#prompt", text);
  await page.click("#sendPrompt");
}
/** Wait until the conversation shows `pattern`; answers all of its text. */
export const saidInChat = (page, pattern) =>
  until(`the chat shows ${pattern}`, async () => {
    const text = await page.locator("#messages").innerText();
    return pattern.test(text) && text;
  });
export const inDialog = (page, name) =>
  page.locator("dialog[open]").getByRole("button", { name, exact: true });
/** The bodies of the requests to the model, in order. */
export const asked = () =>
  server.requests
    .filter(({ url, method }) => method === "POST" && url.startsWith("/v1/"))
    .map(({ body }) => JSON.parse(body));
/** A reply that calls one tool. */
export const toolCall = (name, args) => ({
  tool_calls: [
    {
      id: `call_${name}`,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});
