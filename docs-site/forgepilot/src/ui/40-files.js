/* Workspace: the project's files. The tree, what a person can do with one
   file, and one way to change files that can always be undone. */
const wsRoot = $("#wsRoot");
const wsIsNarrow = () => !matchMedia("(min-width: 1100px)").matches;
const wsIsTouch = () => matchMedia("(pointer: coarse)").matches;
const wsBaseName = (path) => path.split("/").pop();

/* ---------- changing files, with undo ---------- */
/** Save a restore point, change the files, and offer to take it back. */
function wsApply(label, next, { active, message }) {
  snapshot(label);
  const before = state;
  const changed = setFiles(next, { active });
  if (!changed.length) return changed;
  const after = state.files;
  toast(message, {
    action: "Undo",
    run: () => wsRevert(before, after, changed),
  });
  return changed;
}
/** Put the changed files back, except those that changed again since. */
function wsRevert(before, after, changed) {
  let files = state.files;
  const back = [];
  const newer = [];
  for (const path of changed) {
    if (readFile(files, path) !== readFile(after, path)) {
      newer.push(path);
      continue;
    }
    const old = readFile(before.files, path);
    files =
      old === null ? withoutFile(files, path) : withFile(files, path, old);
    back.push(path);
  }
  const again = (list, old) => [
    ...new Set([...list, ...old.filter((path) => back.includes(path))]),
  ];
  state = {
    ...state,
    pinned: again(state.pinned, before.pinned),
    openTabs: again(state.openTabs, before.openTabs),
  };
  setFiles(files, {
    active:
      back.includes(before.active) || back.includes(state.active)
        ? before.active
        : state.active,
  });
  toast(
    newer.length
      ? `Undone, except ${newer.join(", ")}: changed since then.`
      : "Undone.",
    { long: newer.length > 0 },
  );
}

/* ---------- names ---------- */
/** Why a path cannot be used for a new file, or "" when it can. */
const wsPathProblem = (path, except) =>
  pathClash(except ? withoutFile(state.files, except) : state.files, path) ??
  "";
/** The same for a folder, which may be there already. */
function wsFolderProblem(path) {
  const start = `${normalizePath(path)}/`.toLowerCase();
  const others = Object.entries(state.files).filter(
    ([other]) => !other.toLowerCase().startsWith(start),
  );
  return pathClash(Object.fromEntries(others), path) ?? "";
}
/** Ask for a path until it is a good one; resolves to it, or to null. */
async function wsAskPath({ title, value = "", label, check = wsPathProblem }) {
  let typed = value;
  let problem = "";
  for (;;) {
    const field = make("input", {
      class: "ask-field",
      "aria-label": title,
      "aria-describedby": "wsPathProblem",
      placeholder: "src/new-module.js",
      autocapitalize: "off",
      autocomplete: "off",
      spellcheck: "false",
    });
    field.value = typed;
    const note = make("p", {
      id: "wsPathProblem",
      class: "ws-path-problem",
      role: "status",
      text: problem || "Use / for folders, like src/app.js.",
    });
    note.classList.toggle("danger", Boolean(problem));
    field.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Enter") return;
      event.preventDefault();
      field.closest("dialog").querySelector(".primary").click();
    });
    const answer = await ask({
      title,
      body: make("div", { class: "stack" }, field, note),
      focus: field,
      buttons: [
        { label: "Cancel", value: null },
        { label, value: () => field.value, kind: "primary" },
      ],
    });
    if (answer === null) return null;
    typed = answer;
    problem = check(typed);
    if (!problem) return normalizePath(typed);
  }
}
async function newFile() {
  const path = await wsAskPath({ title: "New file", label: "Create" });
  if (!path) return;
  setFiles(withFile(state.files, path, ""));
  openFile(path);
  if (!wsIsTouch()) $("#editor").focus();
}

/* ---------- opening ---------- */
/** Show a file in the editor. False, with a message, when there is none. */
function openFile(wanted, { line, preview = false } = {}) {
  if (!hasFile(state.files, wanted)) {
    toast(`${wanted} is not in this project.`);
    return false;
  }
  const path = normalizePath(wanted);
  const parts = path.split("/").slice(0, -1);
  while (parts.length) {
    wsFolds.delete(parts.join("/"));
    parts.pop();
  }
  const tabs = [...state.openTabs, state.active, path].filter(Boolean);
  state = { ...state, active: path, openTabs: [...new Set(tabs)] };
  save();
  if (currentView !== "workspace") switchView("workspace");
  wsDrawer(false);
  render("files", "editor", "side");
  if (line) wsGoToLine(line);
  if (preview) openPreview(path);
  return true;
}
function wsCloseTab(path) {
  const tabs = wsTabPaths();
  const index = tabs.indexOf(path);
  const left = tabs.filter((other) => other !== path);
  state = {
    ...state,
    openTabs: left,
    active:
      state.active === path
        ? (left[Math.min(index, left.length - 1)] ?? "")
        : state.active,
  };
  save();
  render("files", "editor", "side");
}
/** The open files; the current one always has a tab. */
const wsTabPaths = () =>
  state.active && !state.openTabs.includes(state.active)
    ? [...state.openTabs, state.active]
    : state.openTabs;

/* ---------- one file's actions ---------- */
async function wsRename(from) {
  const to = await wsAskPath({
    title: `Rename ${from}`,
    value: from,
    label: "Rename",
    check: (path) => wsPathProblem(path, from),
  });
  if (!to || to === from) return;
  if (!hasFile(state.files, from) || wsPathProblem(to, from)) {
    toast("The files changed in the meantime. Nothing was renamed.");
    return;
  }
  const moved = (list) => list.map((path) => (path === from ? to : path));
  const wasActive = state.active === from;
  wsMoveSpot(from, to);
  const next = renameFile(state.files, from, to);
  state = {
    ...state,
    pinned: moved(state.pinned),
    openTabs: moved(state.openTabs),
  };
  const isShown = wsPreview.entry === from && wsPreviewKind(to);
  if (isShown) wsPreview.entry = to;
  setFiles(next, { active: wasActive ? to : state.active });
  if (isShown) wsLoadPreview();
  toast(`Renamed to ${to}.`);
}
function wsDuplicate(path) {
  const [, stem, end] = /^(.*?[^/])((?:\.[^./]+)?)$/.exec(path);
  let copy = `${stem}-copy${end}`;
  for (let n = 2; normalizePath(copy) && wsPathProblem(copy); n += 1)
    copy = `${stem}-copy-${n}${end}`;
  if (!normalizePath(copy)) {
    toast("That name is too long to copy. Rename the file first.");
    return;
  }
  setFiles(withFile(state.files, copy, state.files[path]));
  openFile(copy);
}
function wsPin(path) {
  const pinned = state.pinned.includes(path)
    ? state.pinned.filter((other) => other !== path)
    : [...state.pinned, path];
  state = { ...state, pinned };
  save();
  render("files");
}
function wsDelete(path) {
  if (!hasFile(state.files, path)) return;
  const tabs = wsTabPaths().filter((other) => other !== path);
  wsApply(`Before deleting ${path}`, withoutFile(state.files, path), {
    active: state.active === path ? tabs.at(-1) : state.active,
    message: `Deleted ${path}.`,
  });
}
function wsFileMenu(path) {
  openSheet([
    { label: "Rename", icon: "edit", run: () => wsRename(path) },
    { label: "Duplicate", icon: "copy", run: () => wsDuplicate(path) },
    {
      label: "Download",
      icon: "download",
      run: () => wsSaveFile(wsBaseName(path), state.files[path], "text/plain"),
    },
    {
      label: state.pinned.includes(path) ? "Unpin" : "Pin to the top",
      icon: "pin",
      run: () => wsPin(path),
    },
    {
      label: "Add to chat",
      icon: "insert",
      run: () => {
        openAssistant(true);
        insertIntoPrompt(mentionToken("file", path));
      },
    },
    {
      label: "Delete",
      icon: "trash",
      danger: true,
      run: () => wsDelete(path),
    },
  ]);
}

/* ---------- the tree ---------- */
const wsFolds = new Set(
  (() => {
    try {
      const saved = JSON.parse(localGet("forgepilot-folds"));
      return Array.isArray(saved) ? saved : [];
    } catch (_) {
      return [];
    }
  })(),
);
const wsTree = { sign: "" };
function wsFold(path) {
  if (!wsFolds.delete(path)) wsFolds.add(path);
  localSet("forgepilot-folds", JSON.stringify([...wsFolds]));
  render("files");
}
const wsFileRow = (path, name, place = "tree") =>
  make(
    "li",
    { class: `ws-row${path === state.active ? " active" : ""}` },
    make(
      "button",
      {
        type: "button",
        class: "ws-file",
        title: path,
        "data-file": path,
        "data-key": `${place}:${path}`,
        "aria-current": path === state.active ? "true" : null,
      },
      icon("file"),
      make("span", { class: "fname", text: name }),
    ),
    make(
      "button",
      {
        type: "button",
        class: "ws-row-more",
        "aria-label": `Actions for ${path}`,
        "data-more": path,
        "data-key": `${place}-more:${path}`,
      },
      icon("more"),
    ),
  );
const wsTreeList = (nodes) =>
  make(
    "ul",
    {},
    ...nodes.map((node) => {
      if (node.type === "file") return wsFileRow(node.path, node.name);
      const open = !wsFolds.has(node.path);
      return make(
        "li",
        {},
        make(
          "button",
          {
            type: "button",
            class: "ws-folder",
            title: node.path,
            "data-fold": node.path,
            "data-key": `fold:${node.path}`,
            "aria-expanded": String(open),
          },
          icon("chevron"),
          make("span", { class: "fname", text: node.name }),
        ),
        open && wsTreeList(node.children),
      );
    }),
  );
const wsEmptyProject = () =>
  make(
    "div",
    { class: "ws-empty" },
    make("p", { text: "This project has no files yet." }),
    make("button", {
      type: "button",
      class: "primary",
      text: "New file",
      onclick: () => newFile(),
    }),
    make("button", {
      type: "button",
      class: "secondary",
      text: "Import",
      onclick: () => openImport(),
    }),
    make("button", {
      type: "button",
      class: "ghost",
      text: "Start from the sample",
      onclick: () => {
        setFiles({ ...defaults.files });
        openFile(Object.keys(defaults.files)[0]);
      },
    }),
  );
renderers.files = () => {
  const paths = Object.keys(state.files);
  const filter = $("#fileFilter").value.trim().toLowerCase();
  const { active, pinned } = state;
  const sign = JSON.stringify([paths, active, pinned, [...wsFolds], filter]);
  if (sign === wsTree.sign) return;
  wsTree.sign = sign;
  const tree = $("#fileTree");
  const focused = document.activeElement;
  const key = tree.contains(focused) ? focused.dataset.key : null;
  const top = tree.scrollTop;
  $("#fileFilter").classList.toggle("hidden", !paths.length);
  if (!paths.length) tree.replaceChildren(wsEmptyProject());
  else if (filter) {
    const words = filter.split(/\s+/);
    const found = paths
      .filter((path) => words.every((w) => path.toLowerCase().includes(w)))
      .sort();
    tree.replaceChildren(
      found.length
        ? make("ul", {}, ...found.map((path) => wsFileRow(path, path)))
        : make("p", { class: "muted", text: "No file matches." }),
    );
  } else {
    tree.replaceChildren(
      ...(pinned.length
        ? [
            make("p", { class: "muted ws-group", text: "Pinned" }),
            make(
              "ul",
              { class: "ws-pinned" },
              ...pinned.map((path) =>
                wsFileRow(path, wsBaseName(path), "pinned"),
              ),
            ),
            make("p", { class: "muted ws-group", text: "All files" }),
          ]
        : []),
      wsTreeList(buildTree(paths).children),
    );
  }
  tree.scrollTop = top;
  if (key)
    $$("[data-key]", tree)
      .find((n) => n.dataset.key === key)
      ?.focus();
};

on("#fileTree", "click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const { file, more, fold } = button.dataset;
  if (file !== undefined) openFile(file);
  else if (more !== undefined) wsFileMenu(more);
  else if (fold !== undefined) wsFold(fold);
});
on("#fileFilter", "input", () => render("files"));
on("#newFile2", "click", () => newFile());
on("#wsNoneNew", "click", () => newFile());
on("#wsImport", "click", () => openImport());
on("#wsExport", "click", () =>
  openSheet([
    {
      label: "Zip of all files",
      icon: "download",
      run: () => exportZip(),
    },
    {
      label: "Workspace file",
      detail: "Files, chats, rules and agents. Never your key.",
      icon: "share",
      run: () => exportWorkspaceFile(),
    },
  ]),
);

/* ---------- the drawer (small screens) and its two panes ---------- */
function wsDrawer(open) {
  const was = wsRoot.classList.contains("ws-drawer-open");
  if (was === open) return;
  wsRoot.classList.toggle("ws-drawer-open", open);
  $("#wsFilesOpen").setAttribute("aria-expanded", String(open));
  wsRoot.scrollTop = 0;
  if (open) $("#wsFilesClose").focus();
  else if ($("#wsFiles").contains(document.activeElement))
    $("#wsFilesOpen").focus();
}
function wsShowPane(name) {
  for (const [pane, button] of [
    ["Tree", "#wsShowTree"],
    ["Search", "#wsShowSearch"],
  ]) {
    $(`#ws${pane}Pane`).classList.toggle("hidden", pane !== name);
    $(button).classList.toggle("active", pane === name);
    $(button).setAttribute("aria-pressed", String(pane === name));
  }
}
on("#wsFilesOpen", "click", () =>
  wsDrawer(!wsRoot.classList.contains("ws-drawer-open")),
);
on("#wsFilesClose", "click", () => wsDrawer(false));
on("#wsScrim", "click", () => wsDrawer(false));
on("#wsFiles", "keydown", (event) => {
  if (event.key === "Escape") wsDrawer(false);
});
on("#wsShowTree", "click", () => wsShowPane("Tree"));
on("#wsShowSearch", "click", () => {
  wsShowPane("Search");
  $("#wsSearchText").focus();
});
