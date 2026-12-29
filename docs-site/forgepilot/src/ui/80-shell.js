/* Sidebar, dock, top bar, status line, sheets, theme and the first screen. */
const shellViews = [
  "chat",
  "workspace",
  "models",
  "agents",
  "arena",
  "docs",
  "history",
  "settings",
];
const shellModes = {
  chat: { icon: "💬", label: "Chat", detail: "Talk about your code" },
  plan: {
    icon: "🗺️",
    label: "Plan",
    detail: "Read the project, change nothing",
  },
  edit: { icon: "✏️", label: "Edit", detail: "Rewrite the open file" },
  agent: {
    icon: "🤖",
    label: "Agent",
    detail: "Work on the project with tools",
  },
};
const shellProviders = {
  ollama: {
    icon: "🏠",
    label: "Local",
    detail: "A model on your own computer",
  },
  openrouter: {
    icon: "☁️",
    label: "OpenRouter",
    detail: "Models in the cloud",
  },
};
for (const node of $$("[data-icon]")) node.prepend(icon(node.dataset.icon));

/* ---------- sheets ---------- */
/** Dragging `node` down from its top closes it. */
function shellSwipeDown(node, close) {
  let start = null;
  const reset = () => {
    start = null;
    node.style.transform = "";
  };
  const moved = (event) => event.changedTouches[0].clientY - start;
  const passive = { passive: true };
  const begin = (event) => {
    const free = event.touches.length === 1 && node.scrollTop <= 0;
    start = free ? event.touches[0].clientY : null;
  };
  const drag = (event) => {
    if (start === null) return;
    node.style.transform = `translateY(${Math.max(0, moved(event))}px)`;
  };
  const drop = (event) => {
    const far = start !== null && moved(event) > 70;
    reset();
    if (far) close();
  };
  node.addEventListener("touchstart", begin, passive);
  node.addEventListener("touchmove", drag, passive);
  node.addEventListener("touchend", drop, passive);
  node.addEventListener("touchcancel", reset, passive);
}
/** A dialog that Escape and a tap outside close, removed once it is closed. */
function shellDialog(props, inner) {
  const dialog = make("dialog", props, inner);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
/** `icon` is a name from 08-icons.js or an emoji. */
function openSheet(items, title = "Menu") {
  const inner = make(
    "div",
    { class: "sheet-inner" },
    make("div", { class: "sheet-grab" }),
  );
  for (const item of items) {
    const known = item.icon && Object.hasOwn(iconPaths, item.icon);
    const picture = known ? icon(item.icon) : item.icon;
    inner.append(
      make(
        "button",
        {
          type: "button",
          class: `sheet-item${item.danger ? " danger" : ""}`,
          onclick: () => {
            dialog.close();
            item.run();
          },
        },
        picture && make("span", { class: "sheet-icon" }, picture),
        make(
          "span",
          { class: "sheet-text" },
          make("b", { text: item.label }),
          item.detail && make("small", { text: item.detail }),
        ),
      ),
    );
  }
  inner.append(
    make("button", {
      type: "button",
      class: "ghost",
      text: "Cancel",
      onclick: () => dialog.close(),
    }),
  );
  const dialog = shellDialog(
    { class: "sheet-dialog", "aria-label": title },
    inner,
  );
  shellSwipeDown(inner, () => dialog.close());
  buzz();
}

/* ---------- what the buttons do ---------- */
function shellSetMode(mode) {
  state = { ...state, mode };
  save();
  render();
}
function shellSetProvider(provider) {
  state = { ...state, provider };
  save();
  render();
}
const shellChoices = (choices, current, pick) =>
  Object.entries(choices).map(([name, choice]) => ({
    ...choice,
    detail: name === current ? `${choice.detail} (in use)` : choice.detail,
    run: () => pick(name),
  }));
function shellToggleTheme() {
  const theme = state.settings.theme === "light" ? "dark" : "light";
  state = { ...state, settings: { ...state.settings, theme } };
  save();
  render("theme", "settings");
}
const shellToggleAssistant = () =>
  openAssistant($("#assistantPanel").classList.contains("collapsed"));
const shellExport = () =>
  openSheet(
    [
      {
        icon: "file",
        label: "Project files",
        detail: "A .zip to use anywhere",
        run: () => exportZip(),
      },
      {
        icon: "download",
        label: "Whole workspace",
        detail: "One file to import here again",
        run: () => exportWorkspaceFile(),
      },
    ],
    "Export",
  );
const shellMore = () =>
  openSheet(
    [
      { icon: "🥊", label: "Arena", run: () => switchView("arena") },
      { icon: "📚", label: "Docs and rules", run: () => switchView("docs") },
      { icon: "📊", label: "History", run: () => switchView("history") },
      { icon: "⚙️", label: "Settings", run: () => switchView("settings") },
      { icon: "⬆️", label: "Import", run: () => openImport() },
      { icon: "⬇️", label: "Export", run: shellExport },
      { icon: "📱", label: "Install help", run: () => pwaInstallHelp() },
    ],
    "More",
  );

for (const button of $$(".nav [data-view], .mobile-dock [data-view]"))
  on(button, "click", () => switchView(button.dataset.view));
on("#dockMore", "click", shellMore);
on("#importBtn", "click", () => openImport());
on("#exportBtn", "click", shellExport);
on("#newChatBtn", "click", () => newChat());
on("#paletteBtn", "click", () => openPalette());
on("#toggleAssistant", "click", shellToggleAssistant);
on("#stopBtn", "click", stopTask);
on("#topStop", "click", stopTask);
on("#miniModel", "click", () => switchView("models"));
on("#miniProvider", "click", () =>
  openSheet(
    shellChoices(shellProviders, state.provider, shellSetProvider),
    "Provider",
  ),
);
on("#miniMode", "click", () =>
  openSheet(shellChoices(shellModes, state.mode, shellSetMode), "Mode"),
);
when("view", (name) => {
  const inDock = $(`.mobile-dock [data-view="${name}"]`);
  $("#dockMore").classList.toggle("active", !inDock);
});

/* ---------- drawing ---------- */
renderers.side = () => {
  const id = modelFor();
  const model = id ? modelInfo(id)?.name || id : "Choose a model";
  const provider = shellProviders[state.provider].label;
  const mode = shellModes[state.mode].label;
  const limit = state.settings.spendLimit;
  const cost = sessionCost();
  const pill = (selector, what, text) => {
    $(`${selector} span`).textContent = text;
    $(selector).setAttribute("aria-label", `${what}: ${text}. Change`);
  };
  pill("#miniModel", "Model", model);
  pill("#miniProvider", "Provider", provider);
  pill("#miniMode", "Mode", mode);
  $("#modeMetric").textContent = mode;
  $("#fileCount").textContent = Object.keys(state.files).length;
  $("#modelCount").textContent = state.models.length;
  $("#costMetric").textContent = cost ? money(cost) : "$0";
  $("#costNote").textContent = limit
    ? `this chat, limit ${money(limit)}`
    : "this chat";
};
const shellProblemButton = make("button", {
  type: "button",
  class: "secondary hidden",
  id: "statusAction",
  onclick: () => store.problem?.run?.(),
});
$(".status").append(shellProblemButton);
renderers.busy = () => {
  const { task } = running;
  const { problem } = store;
  const text = problem?.text ?? (task ? `${task.label} is running` : "Ready");
  $(".status").classList.toggle("problem", Boolean(problem));
  $("#appRoot").classList.toggle("has-problem", Boolean(problem));
  shellProblemButton.classList.toggle("hidden", !problem?.action);
  shellProblemButton.textContent = problem?.action ?? "";
  $("#statusDot").classList.toggle("busy", Boolean(task));
  // Screen readers say it again on every write, so write only what is new.
  if ($("#statusText").textContent !== text)
    $("#statusText").textContent = text;
  for (const button of $$("#stopBtn, #topStop"))
    button.classList.toggle("hidden", !task);
};
renderers.theme = () => {
  const { theme, animations } = state.settings;
  document.body.dataset.theme = theme;
  document.body.classList.toggle("no-anim", !animations);
  $('meta[name="theme-color"]').content =
    theme === "light" ? "#eef1f8" : "#080b16";
};

/* ---------- first run ---------- */
const shellWelcomedKeys = [
  "forgepilot-welcomed",
  `${storeKey}-welcomed`,
  `${legacyKey}-welcomed`,
];
when("boot", () => {
  const dialog = $("#welcome");
  if (shellWelcomedKeys.some(localGet)) {
    dialog.remove();
    return;
  }
  const choose = (selector, run) =>
    on(selector, "click", () => {
      dialog.close();
      run();
    });
  choose("#welcomeLocal", () => {
    shellSetProvider("ollama");
    switchView("models");
    detectLocal();
  });
  choose("#welcomeCloud", () => {
    shellSetProvider("openrouter");
    switchView("models");
    $("#openRouterKey")?.focus();
  });
  choose("#startBtn", () => {});
  on(dialog, "close", () => {
    localSet("forgepilot-welcomed", "1");
    dialog.remove();
  });
  dialog.showModal();
});
