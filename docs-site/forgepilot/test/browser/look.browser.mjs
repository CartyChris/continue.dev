// How the shipped page looks: nothing sticks out, everything can be tapped and
// has a name, focus goes into dialogs and back, and pictures of it all. Part of
// page.browser.mjs.
import assert from "node:assert/strict";
import {
  NAME,
  SIZES,
  goTo,
  inDialog,
  pageTest,
  saidInChat,
  send,
  server,
  shot,
  showChat,
  toolCall,
  until,
} from "./kit.mjs";

const VIEWS = [
  "chat",
  "workspace",
  "models",
  "agents",
  "arena",
  "docs",
  "history",
  "settings",
];
const LONG = "src/components/really/long/path/to/some-file-name.test.js";
const FILES = {
  "index.html": "<!doctype html>\n<h1>Welcome, builder!</h1>\n",
  [LONG]: 'test("adds", () => {\n  expect(1 + 1).toBe(2);\n});\n',
  "src/components/really/long/path/to/another-file-name.module.css":
    ".button {\n  color: red;\n}\n",
  "docs/decisions/2026/why-the-parser-reads-everything-twice.md": "# Why\n",
};
const ANSWER = `Here is what \`${LONG}\` does:

1. It **loads** the module.
2. It checks the sum.

| Step | File | What happens there |
| --- | --- | --- |
| 1 | \`some-file-name.test.js\` | The test asks for a sum |
| 2 | \`another-file-name.module.css\` | Nothing at all |

\`\`\`js ${LONG}
test("adds", () => {
  expect(1 + 1).toBe(2); // a comment that makes this line longer than a phone is wide
});
\`\`\`

- A last point
- And one more
`;
/** A chat, a model and files with names that are hard to fit. */
const crowded = () => ({
  files: FILES,
  active: LONG,
  ctx: Object.keys(FILES)
    .slice(1)
    .map((path) => `@${path}`),
  models: [
    {
      id: "local/test",
      name: "Anthropic: Claude Sonnet 4.5 Extended Thinking",
      description: "A model with a long name.",
      context_length: 200000,
      supported_parameters: ["tools", "temperature"],
    },
  ],
  sessionId: "crowded",
  sessions: [
    {
      id: "crowded",
      title: `Explain ${LONG} step by step, in plain words`,
      updatedAt: Date.now(),
      messages: [
        { role: "user", content: `Explain ${LONG}`, ctx: [`@${LONG}`] },
        { role: "assistant", content: ANSWER, model: "test" },
        { role: "user", content: "Is that all?" },
        { role: "assistant", content: "Yes.", model: "test" },
      ],
    },
  ],
});

/* ---------- looking for faults ---------- */
/** Runs in the page. Lines about what is wrong with what is on screen now. */
function look({ width, phone }) {
  const all = [...document.body.querySelectorAll("*")];
  const shown = all.filter(
    (el) =>
      el.getClientRects().length &&
      el.checkVisibility?.() !== false &&
      getComputedStyle(el).visibility === "visible" &&
      !el.closest("[inert], svg *"),
  );
  const words = (el) => el.textContent.replace(/\s+/g, " ").trim().slice(0, 60);
  const size = ({ left, right, width, height }) =>
    `${Math.round(width)}x${Math.round(height)} from ${Math.round(left)} to ${Math.round(right)}`;
  const about = (el) => {
    const parts = [];
    for (let at = el; at && at !== document.body; at = at.parentElement) {
      const first = at.classList[0];
      parts.unshift(
        at.id ? `#${at.id}` : `${at.localName}${first ? `.${first}` : ""}`,
      );
      if (at.id) break;
    }
    return `${parts.join(" > ")} "${words(el)}" ${size(el.getBoundingClientRect())}`;
  };

  // Made to scroll sideways. A view also has overflow: auto, but only to scroll
  // down, so having it is not enough.
  const sideways =
    "pre, table, textarea, .diff, .tabs, .filterbar, .ws-tabs, .ws-keys, .ws-preview-tools, .ws-stage";
  const mayStickOut = (el) => {
    for (let up = el.parentElement; up; up = up.parentElement)
      if (
        up.matches(sideways) &&
        /auto|scroll/.test(getComputedStyle(up).overflowX)
      )
        return true;
    // The layers of the editor are cut off by the box around the textarea.
    return Boolean(el.closest("#wsEditorBox [aria-hidden=true]"));
  };
  const out = new Set(
    shown.filter(
      (el) => el.getBoundingClientRect().right > width + 1 && !mayStickOut(el),
    ),
  );
  const wrong = [...out]
    .filter((el) => !out.has(el.parentElement))
    .map((el) => `sticks out: ${about(el)}`);

  /** How high the part of a button is that takes a tap. */
  const tapHeight = (el) => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const middle = rect.top + rect.height / 2;
    const hits = (y) => el.contains(document.elementFromPoint(x, y));
    if (!hits(middle))
      // Under a dialog or the chat it takes none; off the screen it may later.
      return document.elementFromPoint(x, middle) ? Infinity : rect.height;
    let [top, bottom] = [middle, middle];
    while (top > middle - 30 && hits(top - 1)) top -= 1;
    while (bottom < middle + 30 && hits(bottom + 1)) bottom += 1;
    return Math.max(rect.height, bottom - top);
  };
  const main = [
    document.querySelector("#composer"),
    document.querySelector("#viewTitle").parentElement,
    document.querySelector("#dockMore").parentElement,
    document.querySelector("#approvalTitle")?.closest("dialog"),
  ];
  const notes = [];
  if (phone)
    for (const el of shown)
      if (el.localName === "button" && tapHeight(el) < 40) {
        const isMain = main.some((bar) => bar?.contains(el));
        (isMain ? wrong : notes).push(`under 40px high: ${about(el)}`);
      }

  const spoken = (node) => {
    const copy = node.cloneNode(true);
    for (const part of copy.querySelectorAll(
      "[aria-hidden=true], select, textarea",
    ))
      part.remove();
    return copy.textContent;
  };
  const named = (el) =>
    [
      el.getAttribute("aria-label"),
      el.title,
      ...(el.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent),
      ...[...(el.labels ?? [])].map(spoken),
      el.localName === "button" && spoken(el),
    ].some((text) => text && text.trim());
  const controls = "button, input, select, textarea";
  for (const el of shown)
    if (el.matches(controls) && !el.closest("[aria-hidden=true]") && !named(el))
      wrong.push(`has no name: ${about(el)}`);

  const ids = all.map((el) => el.id).filter(Boolean);
  for (const id of new Set(ids.filter((id, at) => ids.indexOf(id) !== at)))
    wrong.push(`used more than once: #${id}`);
  return { wrong, notes };
}

const noted = new Set();
/**
 * Adds what is wrong now to `faults`, each fault once, with the first place
 * that showed it. Small buttons only go to the log.
 */
async function inspect(page, faults, where) {
  const { width } = page.viewportSize();
  const found = await page.evaluate(look, { width, phone: width < 500 });
  for (const line of found.wrong)
    if (!faults.some((fault) => fault.endsWith(`: ${line}`)))
      faults.push(`${where}: ${line}`);
  for (const line of found.notes) {
    const note = `${width}px, ${line}`;
    if (!noted.has(note)) console.log(`NOTE ${NAME} ${where} ${note}`);
    noted.add(note);
  }
}
const isFine = (faults) =>
  assert.ok(!faults.length, `${faults.length} faults\n${faults.join("\n")}`);

for (const width of Object.keys(SIZES).map(Number))
  for (const theme of ["light", "dark"])
    pageTest(`every view fits ${width}px, ${theme}`, async (open) => {
      const page = await open({ width, theme, state: crowded() });
      // Asking again keeps the attached files in the message box.
      server.replies.push({
        content: "Working on it",
        gate: new Promise(() => {}),
      });
      await showChat(page);
      await page
        .locator('#messages [data-chat-act="retry"]')
        .last()
        .evaluate((button) => button.click());
      await saidInChat(page, /Working on it/);
      assert.ok(await page.locator("#stopBtn").isVisible(), "nothing runs");
      assert.equal(await page.locator("#ctxChips button").count(), 3);

      const faults = [];
      for (const chat of [true, false]) {
        await showChat(page, chat);
        for (const view of VIEWS) {
          await goTo(page, view);
          await inspect(page, faults, chat ? `${view} and the chat` : view);
        }
      }
      isFine(faults);
    });

/* ---------- pictures ---------- */
const edited = FILES[LONG].replace("1 + 1", "2 + 0");
const scenes = {
  "first-run": {
    seed: { "forgepilot-welcomed": null },
    show: (page) => page.locator("#welcome").waitFor(),
  },
  "chat-answer": {
    state: crowded,
    async show(page) {
      await showChat(page);
      await saidInChat(page, /And one more/);
      await page.locator("#messages pre").first().scrollIntoViewIfNeeded();
    },
  },
  approval: {
    state: () => ({
      ...crowded(),
      mode: "agent",
      settings: { writes: true },
    }),
    async show(page) {
      server.replies.push(
        toolCall("edit_file", {
          path: LONG,
          edits: [{ old_text: "1 + 1", new_text: "2 + 0" }],
        }),
      );
      await send(page, "Use other numbers");
      await inDialog(page, "Allow").waitFor();
    },
  },
  changes: {
    state: () => ({ ...crowded(), mode: "edit" }),
    async show(page) {
      server.replies.push(`\`\`\`js\n${edited}\`\`\`\n`);
      await send(page, "Use other numbers");
      await page.locator("#acceptDiff").waitFor();
      await page.locator("#acceptDiff").scrollIntoViewIfNeeded();
    },
  },
  preview: {
    state: () => ({ ...crowded(), active: "index.html" }),
    async show(page) {
      await showChat(page, false);
      await goTo(page, "workspace");
      await page.click("#previewBtn");
      await page
        .frameLocator("#wsPreview iframe")
        .getByText("Welcome, builder!")
        .waitFor();
    },
  },
  palette: {
    state: crowded,
    async show(page) {
      await showChat(page, false);
      await page.click("#paletteBtn");
      await page.locator("#paletteInput").waitFor();
    },
  },
};
for (const [scene, { state, seed, show }] of Object.entries(scenes))
  for (const [width, theme] of [
    [360, "dark"],
    [390, "light"],
    [390, "dark"],
    [1280, "light"],
    [1280, "dark"],
  ])
    pageTest(`${scene} fits ${width}px, ${theme}`, async (open) => {
      const page = await open({
        ...{ width, theme, seed },
        state: { ...state?.() },
      });
      await show(page);
      if (width !== 360) await shot(page, `${width}-${theme}-${scene}`);
      const faults = [];
      await inspect(page, faults, scene);
      isFine(faults);
    });

/* ---------- focus ---------- */
/** Whether the focus is in `box`, or on it. */
const hasFocus = (page, box) =>
  page.evaluate((box) => Boolean(document.activeElement?.closest(box)), box);
/** Opens `box` with the keyboard, closes it with Escape, looks at the focus. */
async function throughAndBack(page, faults, from, box, key = "Enter") {
  await page.locator(from).focus();
  await page.keyboard.press(key);
  await page.locator(box).waitFor();
  if (!(await hasFocus(page, box))) faults.push(`${from}: focus stays outside`);
  await page.keyboard.press("Escape");
  await page.locator(box).waitFor({ state: "detached" });
  if (!(await hasFocus(page, from))) {
    const now = await page.evaluate(() => {
      const { localName, id } = document.activeElement ?? {};
      return `${localName}#${id}`;
    });
    faults.push(`${from}: focus goes to ${now} afterwards`);
  }
}
const DIALOG = "dialog[open]";

pageTest("focus goes into dialogs and back, 1280px", async (open) => {
  const page = await open({
    state: { ...crowded(), mode: "agent", settings: { writes: true } },
  });
  const faults = [];
  for (const from of ["#paletteBtn", "#miniMode", "#assistantMore"])
    await throughAndBack(page, faults, from, DIALOG);
  await throughAndBack(page, faults, "#attachBtn", DIALOG);
  await goTo(page, "workspace");
  await throughAndBack(page, faults, "#wsMore", DIALOG);

  server.replies.push(
    toolCall("delete_file", { path: "index.html" }),
    "I left it alone.",
  );
  await page.fill("#prompt", "Clean up");
  await throughAndBack(page, faults, "#prompt", DIALOG);
  await saidInChat(page, /I left it alone/);
  isFine(faults);
});

pageTest("focus goes into sheets and back, 390px", async (open) => {
  const page = await open({ width: 390 });
  const faults = [];
  for (const from of ["#dockMore", "#paletteBtn"])
    await throughAndBack(page, faults, from, DIALOG);
  await goTo(page, "workspace");
  await throughAndBack(page, faults, "#previewBtn", "#wsPreview");
  isFine(faults);
});
