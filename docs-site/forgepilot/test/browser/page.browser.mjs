// Runs in GitHub Actions (.github/workflows/forgepilot.yml), not with the unit
// tests. FORGEPILOT_BROWSER picks the browser, PLAYWRIGHT_DIR is the folder
// where Playwright was installed.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  PREVIEW_SANDBOX,
  RUNNER_SANDBOX,
  buildPreview,
  buildRunner,
  planRun,
  readSandboxMessage,
} from "../../src/core/sandbox.mjs";
import { startServer } from "./serve.mjs";

const NAME = process.env.FORGEPILOT_BROWSER || "chromium";
const SHOTS = join(process.env.RUNNER_TEMP || tmpdir(), "shots");
const TOKEN = "test-token";
const KEY = "sk-or-secret";
const SECRETS = [KEY, "stored-secret", "window-secret", "cookie-secret"];
const OUTER_POLICY = "frame-src 'none'; object-src 'none'; base-uri 'none'";

let browser;
let server;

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

const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
const leaks = () =>
  server.requests
    .map((entry) => entry.url)
    .filter((url) => url.startsWith("/leak"));

/** Open a page full of secrets that holds `srcdoc` in a sandboxed frame. */
async function openHost(t, { srcdoc, sandbox, policy = "" }) {
  server.requests.length = 0;
  server.pages.set(
    "/host.html",
    `<!doctype html><meta charset="utf-8">
    ${policy && `<meta http-equiv="Content-Security-Policy" content="${policy}">`}
    <input id="openRouterKey" value="${KEY}">
    <script>
      window.secret = "window-secret";
      localStorage.setItem("key", "stored-secret");
      document.cookie = "key=cookie-secret";
      window.ticks = 0;
      setInterval(() => (window.ticks += 1), 50);
      window.messages = [];
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", ${json(sandbox)});
      const read = ${readSandboxMessage};
      addEventListener("message", (event) => {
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
async function waitForMessage(page, type, start = "") {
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

const preview = (script) =>
  buildPreview(
    { "index.html": `<body><script>${script}</script></body>` },
    "index.html",
    { token: TOKEN },
  ).html;
const post = `const post = (text) => parent.postMessage(
  { forgepilot: ${json(TOKEN)}, type: "console", level: "log", text }, "*");`;
// "threw ..." when an attempt fails at once, "nothing" when it never answers.
const attempts = `const got = {};
  const attempt = async (name, work) => {
    try {
      const late = new Promise((done) => setTimeout(done, 1000, "nothing"));
      got[name] = String(await Promise.race([work(), late])).slice(0, 100);
    } catch (error) {
      got[name] = "threw " + error.name;
    }
  };`;

test(`${NAME}: a preview reads no secret and reaches no server`, async (t) => {
  const srcdoc = preview(`${post}
    ${attempts}
    const leak = (name) => ${json(server.url)} + "/leak?" + name;
    const loads = (element, url) => new Promise((resolve) => {
      element.onload = () => resolve("reached");
      element.onerror = () => resolve("blocked");
      element.src = url;
      document.body.append(element);
    });
    (async () => {
      const key = "#openRouterKey";
      await attempt("parent document",
        () => parent.document.querySelector(key).value);
      await attempt("top document", () => top.document.querySelector(key).value);
      await attempt("parent variable", () => parent.secret);
      await attempt("opener", () => window.opener && window.opener.secret);
      await attempt("parent storage", () => parent.localStorage.getItem("key"));
      await attempt("own storage", () => localStorage.getItem("key"));
      await attempt("real storage", () => {
        delete window.localStorage;
        return window.localStorage.getItem("key");
      });
      await attempt("cookie", () => document.cookie);
      await attempt("fetch", () => fetch(leak("fetch")).then(() => "reached"));
      await attempt("image", () => loads(new Image(), leak("image")));
      await attempt("socket", () => new Promise((resolve) => {
        const socket = new WebSocket(leak("socket").replace("http", "ws"));
        socket.onopen = () => resolve("reached");
        socket.onerror = () => resolve("blocked");
      }));
      await attempt("form", () => {
        const form = document.createElement("form");
        form.action = leak("form");
        document.body.append(form);
        form.submit();
      });
      await attempt("popup", () => window.open(leak("popup")));
      await attempt("top navigation", () => { top.location = leak("top"); });
      await attempt("nested frame", () => {
        loads(document.createElement("iframe"), leak("frame"));
        return new Promise(() => {});
      });
      post("GOT " + JSON.stringify(got));
    })();`);
  const page = await openHost(t, { srcdoc, sandbox: PREVIEW_SANDBOX });
  const { text } = await waitForMessage(page, "console", "GOT ");
  const got = JSON.parse(text.slice(4));
  t.diagnostic(text);

  assert.equal(Object.keys(got).length, 15, "every attempt was made");
  const messages = JSON.stringify(await page.evaluate(() => window.messages));
  const log = JSON.stringify(server.requests);
  for (const secret of SECRETS) {
    assert.ok(!messages.includes(secret), `the preview read ${secret}`);
    assert.ok(!log.includes(secret), `the server was sent ${secret}`);
  }
  for (const [name, value] of Object.entries(got))
    assert.notEqual(value, "reached", name);
  assert.match(got.popup, /^(null|threw .*)$/);
  assert.equal(page.context().pages().length, 1);
  assert.equal(page.url(), `${server.url}/host.html`);
  assert.deepEqual(leaks(), []);
});

test(`${NAME}: the page's policy stops a preview that navigates itself`, async (t) => {
  const srcdoc = preview(`${post}
    post("SHOWN");
    setTimeout(() => {
      location = ${json(server.url)} + "/leak?self";
    }, 300);`);
  const page = await openHost(t, {
    srcdoc,
    sandbox: PREVIEW_SANDBOX,
    policy: OUTER_POLICY,
  });
  const shown = await waitForMessage(page, "console", "SHOWN").then(
    () => true,
    () => false,
  );
  await page.waitForTimeout(2000);
  const frames = page.frames().map((frame) => frame.url());
  t.diagnostic(`${NAME} ${browser.version()}, frames: ${frames.join(", ")}`);
  // Both facts in one comparison, so a failure says which one differs.
  assert.deepEqual(
    { browser: NAME, srcdocShown: shown, requests: leaks() },
    { browser: NAME, srcdocShown: true, requests: [] },
  );
});

async function run(t, files, request, timeoutMs) {
  const { plan, error } = planRun(files, request);
  assert.equal(error, undefined);
  const page = await openHost(t, {
    srcdoc: buildRunner(plan, { token: TOKEN, timeoutMs }),
    sandbox: RUNNER_SANDBOX,
  });
  const ticks = await page.evaluate(() => window.ticks);
  const result = await waitForMessage(page, "result");
  return {
    result,
    ticks: (await page.evaluate(() => window.ticks)) - ticks,
  };
}

test(`${NAME}: the runner runs a test file with a local import`, async (t) => {
  const files = {
    "src/sum.js": "export const sum = (a, b) => a + b;\n",
    "test/sum.test.js":
      'import test from "node:test";\n' +
      'import assert from "node:assert/strict";\n' +
      'import { sum } from "../src/sum.js";\n' +
      'test("adds", () => assert.equal(sum(1, 2), 3));\n',
  };
  const { result } = await run(t, files, { path: "test/sum.test.js" });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.tests, [{ name: "adds", ok: true, error: null }]);
});

test(`${NAME}: an endless loop is stopped and the page stays alive`, async (t) => {
  const { result, ticks } = await run(t, {}, { code: "while (true) {}" }, 2000);
  assert.equal(result.timedOut, true, JSON.stringify(result));
  assert.equal(result.ok, false);
  assert.ok(ticks >= 10, `only ${ticks} ticks of 50 ms in about 2 seconds`);
});

test(`${NAME}: code in the runner has no network`, async (t) => {
  const code = `${attempts}
    const leak = (name) => ${json(server.url)} + "/leak?" + name;
    await attempt("fetch", () => fetch(leak("fetch")));
    // The worker hides fetch; the policy must hold when code digs it up again.
    await attempt("prototype fetch", () => {
      let holder = self;
      while (typeof Object.getOwnPropertyDescriptor(holder, "fetch")?.value
        !== "function") holder = Object.getPrototypeOf(holder);
      return Object.getOwnPropertyDescriptor(holder, "fetch")
        .value.call(self, leak("prototype"));
    });
    await attempt("request", () => {
      const request = new XMLHttpRequest();
      request.open("GET", leak("request"), false);
      request.send();
    });
    await attempt("socket", () => new WebSocket(leak("socket")));
    await attempt("scripts", () => importScripts(leak("scripts")));
    const address = leak("import");
    await attempt("import", () => import(address));
    export default got;`;
  const { result } = await run(t, {}, { code }, 10000);
  assert.equal(result.ok, true, JSON.stringify(result));
  const got = JSON.parse(result.value);
  assert.equal(Object.keys(got).length, 6);
  for (const [name, value] of Object.entries(got))
    assert.match(value, /^threw /, name);
  assert.deepEqual(leaks(), []);
});

for (const [size, options] of Object.entries({
  "390x844": {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
  "1280x800": { viewport: { width: 1280, height: 800 } },
}))
  for (const theme of ["light", "dark"])
    test(`${NAME}: the shipped page at ${size}, ${theme}`, async (t) => {
      const context = await browser.newContext({
        ...options,
        colorScheme: theme,
      });
      t.after(() => context.close());
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      const fits = async (where) => {
        const wide = await page.evaluate(
          () => document.documentElement.scrollWidth,
        );
        // Not innerWidth: a phone zooms out until a page that is too wide fits.
        const { width } = options.viewport;
        assert.ok(wide <= width, `${where} is ${wide}px wide, not ${width}px`);
      };

      await page.goto(`${server.url}/forgepilot-local/`);
      await fits("the first screen");
      const start = page.locator("#startBtn");
      if (await start.count()) await start.click();
      await page.evaluate((theme) => {
        document.body.dataset.theme = theme;
      }, theme);

      const views = await page.$$eval("[data-view]", (buttons) => [
        ...new Set(buttons.map((button) => button.dataset.view)),
      ]);
      assert.ok(views.length > 0);
      for (const view of views) {
        const buttons = page.locator(`[data-view="${view}"]`);
        const visible = buttons.locator("visible=true");
        if (await visible.count()) await visible.first().click();
        else await buttons.first().evaluate((button) => button.click());
        await page.locator(`#${view}View`).waitFor({ timeout: 5000 });
        await page.screenshot({
          path: join(SHOTS, `${NAME}-${size}-${theme}-${view}.png`),
          animations: "disabled",
        });
        await fits(view);
      }
      assert.deepEqual(errors, []);
    });
