/* The command palette and the keyboard shortcuts. */
const paletteApple = /Mac|iPhone|iPad/.test(navigator.userAgent);
const paletteKey = paletteApple ? "⌘" : "Ctrl+";
const paletteTestFile = /[._-](test|spec)\.[cm]?[jt]sx?$/;

/** How well `query` fits `text`: higher is better, -1 is not at all. */
function paletteScore(query, text) {
  const hay = text.toLowerCase();
  const startsWord = (at) => at === 0 || /[^\p{L}\p{N}]/u.test(hay[at - 1]);
  const at = hay.indexOf(query);
  if (at >= 0) return 1000 + (startsWord(at) ? 200 : 0) - hay.length / 10;
  const letters = query.replace(/\s+/g, "");
  let score = 0;
  let last = -2;
  for (const letter of letters) {
    const next = hay.indexOf(letter, Math.max(0, last + 1));
    if (next < 0) return -1;
    if (next === last + 1) score += 5;
    else if (startsWord(next)) score += 4;
    last = next;
  }
  // Scattered letters are in almost every long name, so they do not count.
  return score >= letters.length * 2 ? score : -1;
}

function paletteRunTests() {
  const tests = Object.keys(state.files).filter((p) => paletteTestFile.test(p));
  const run = (path) => {
    switchView("workspace");
    return runFile(path);
  };
  if (!tests.length) toast("There are no test files, like app.test.js, yet.");
  else if (tests.length === 1) run(tests[0]);
  else if (tests.includes(state.active)) run(state.active);
  else
    openSheet(
      tests.map((path) => ({
        icon: "play",
        label: path,
        run: () => run(path),
      })),
      "Run which tests?",
    );
}
function paletteCommands() {
  const action = (label, run, words = "") => ({
    kind: "Action",
    label,
    words,
    run,
  });
  const inWorkspace = (run) => () => {
    switchView("workspace");
    run();
  };
  return [
    running.task && action(`Stop ${running.task.label}`, stopTask, "cancel"),
    ...shellViews.map((name) => ({
      kind: "View",
      label: viewTitles[name],
      run: () => switchView(name),
    })),
    action("New chat", () => newChat()),
    action(
      "New file",
      inWorkspace(() => newFile()),
      "create",
    ),
    action(
      "Preview",
      inWorkspace(() => openPreview()),
      "html open page",
    ),
    action("Run tests", paletteRunTests),
    action("Import", () => openImport(), "open upload zip github folder"),
    action("Export", shellExport, "download save zip backup"),
    action("Switch model", () => switchView("models"), "change"),
    action("Find local models", () => detectLocal(), "detect ollama lm studio"),
    action(
      state.settings.theme === "light" ? "Use dark theme" : "Use light theme",
      shellToggleTheme,
      "toggle theme colours",
    ),
    ...Object.entries(shellModes)
      .filter(([mode]) => mode !== state.mode)
      .map(([mode, { label, detail }]) =>
        action(`${label} mode`, () => shellSetMode(mode), `switch ${detail}`),
      ),
    action("Show or hide the assistant", shellToggleAssistant),
    action("Share chat", () => shareChat()),
    action("Undo last change", () => undoLastChange(), "restore"),
    action("Keyboard shortcuts", paletteShortcuts, "help keys"),
  ].filter(Boolean);
}
const paletteOpenChat = (id) => {
  state = switchSession(state, id);
  save();
  render("chat", "side");
  openAssistant(true);
};
/** What fits the typed text, best first. */
function paletteSearch(text) {
  const query = text.trim().toLowerCase();
  const commands = paletteCommands();
  const chats = searchSessions(state, query).map((hit) => ({
    kind: "Chat",
    label: hit.title,
    detail: hit.snippet,
    found: true,
    run: () => paletteOpenChat(hit.id),
  }));
  if (!query) return [...commands, ...chats.slice(0, 5)];
  const files = Object.keys(state.files).map((path) => ({
    kind: "File",
    label: path,
    run: () => {
      switchView("workspace");
      openFile(path);
    },
  }));
  const score = (item) => {
    const own = paletteScore(query, item.label);
    if (own >= 0) return own;
    const other = item.found || item.words?.toLowerCase().includes(query);
    return other ? 100 : -1;
  };
  return [...commands, ...files, ...chats.slice(0, 20)]
    .map((item) => ({ item, score: score(item) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 40)
    .map((entry) => entry.item);
}

function openPalette() {
  let found = [];
  let current = 0;
  const list = make("div", {
    id: "paletteList",
    class: "palette-list",
    role: "listbox",
    "aria-label": "Results",
  });
  const input = make("input", {
    id: "paletteInput",
    role: "combobox",
    placeholder: "Go to a view, file or chat, or do something",
    "aria-label": "Search everything",
    "aria-expanded": "true",
    "aria-controls": "paletteList",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
    enterkeyhint: "go",
  });
  const mark = (next) => {
    const options = [...list.querySelectorAll("[role=option]")];
    if (!options.length) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    current = (next + options.length) % options.length;
    options.forEach((option, i) =>
      option.setAttribute("aria-selected", String(i === current)),
    );
    input.setAttribute("aria-activedescendant", options[current].id);
    options[current].scrollIntoView({ block: "nearest" });
  };
  const run = (item) => {
    if (!item) return;
    dialog.close();
    item.run();
  };
  const draw = () => {
    found = paletteSearch(input.value);
    const options = found.map((item, i) =>
      make(
        "div",
        {
          id: `paletteOption${i}`,
          class: "palette-option",
          role: "option",
          onclick: () => run(item),
        },
        make(
          "span",
          { class: "palette-label" },
          make("b", { text: item.label }),
          item.detail && make("small", { text: item.detail }),
        ),
        make("small", { class: "muted", text: item.kind }),
      ),
    );
    if (!options.length)
      options.push(
        make("p", { class: "muted", text: "Nothing found. Try another word." }),
      );
    list.replaceChildren(...options);
    mark(0);
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") mark(current + 1);
    else if (event.key === "ArrowUp") mark(current - 1);
    else if (event.key === "Enter") run(found[current]);
    else return;
    event.preventDefault();
  });
  const close = make(
    "button",
    {
      type: "button",
      class: "ghost",
      "aria-label": "Close",
      onclick: () => dialog.close(),
    },
    icon("close"),
  );
  const dialog = shellDialog(
    { id: "palette", class: "palette", "aria-label": "Search everything" },
    make(
      "div",
      { class: "palette-inner" },
      make("div", { class: "palette-top" }, input, close),
      list,
    ),
  );
  draw();
  input.focus();
}

/* ---------- shortcuts ---------- */
function paletteShortcuts() {
  const rows = [
    [`${paletteKey}K`, "Search everything"],
    [`${paletteKey}B`, "Files"],
    [`${paletteKey}J`, "Show or hide the assistant"],
    [`${paletteKey}Enter`, "Send"],
    ["?", "This list"],
  ];
  const list = make("dl", { class: "shortcuts" });
  for (const [keys, what] of rows)
    list.append(
      make("dt", {}, make("kbd", { text: keys })),
      make("dd", { text: what }),
    );
  ask({
    title: "Keyboard shortcuts",
    body: list,
    buttons: [{ label: "Close", value: null, kind: "primary" }],
  });
}
const paletteTyping = (target) =>
  Boolean(target.closest?.("input, textarea, select, [contenteditable]"));
on(document, "keydown", (event) => {
  if (event.defaultPrevented || event.altKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  const { key, ctrlKey, metaKey, shiftKey, target } = event;
  const typing = paletteTyping(target);
  const dialog = $("dialog[open]");
  if (!ctrlKey && !metaKey) {
    if (key === "?" && !typing && !dialog) {
      event.preventDefault();
      paletteShortcuts();
    }
    return;
  }
  // On a Mac, Ctrl+K, B and J edit text: they belong to the text field.
  if (paletteApple && !metaKey && typing) return;
  const letter = key.toLowerCase();
  const run = shiftKey
    ? { p: openPalette }[letter]
    : {
        k: openPalette,
        b: () => switchView("workspace"),
        j: shellToggleAssistant,
      }[letter];
  if (!run) return;
  event.preventDefault();
  if (!dialog) run();
  else if (dialog.id === "palette" && run === openPalette) dialog.close();
});
