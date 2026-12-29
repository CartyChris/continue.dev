/* Workspace: getting files in and out. Everything that comes in goes through
   planImport(), which leaves out secrets, big files and unsafe paths. */

/* ---------- picking and reading ---------- */
function wsPickFiles({ accept = "", folder = false, multiple = true }, take) {
  $("#wsPicker")?.remove();
  const input = make("input", {
    type: "file",
    id: "wsPicker",
    class: "hidden",
    "aria-hidden": "true",
    accept: accept || null,
    multiple,
  });
  if (folder) input.setAttribute("webkitdirectory", "");
  input.addEventListener("change", () => {
    const files = [...input.files];
    input.remove();
    if (files.length) take(files);
  });
  document.body.append(input);
  input.click();
}
/** Read picked files as text. What is not text gets `text: null`. */
async function wsReadItems(files) {
  const items = [];
  for (const { file, path } of files) {
    let text = null;
    // planImport() leaves these out, so do not spend time on reading them.
    const wanted =
      file.size <= 1e6 && !/(^|\/)(node_modules|\.git)\//.test(path);
    if (wanted)
      try {
        text = decodeText(new Uint8Array(await file.arrayBuffer()));
      } catch (_) {
        // cannot be read
      }
    items.push({ path, text, size: file.size });
  }
  return items;
}
const wsNamed = (files) =>
  [...files].map((file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
async function wsImportFiles(files) {
  try {
    const only = files.length === 1 ? files[0].file : null;
    if (only && /\.zip$/i.test(only.name)) {
      await wsImportZip(only);
      return;
    }
    if (only && /\.json$/i.test(only.name)) {
      const text = await only.text();
      if (/"kind"\s*:\s*"forgepilot-workspace"/.test(text)) {
        await wsImportWorkspace(text);
        return;
      }
    }
    await wsImportItems(await wsReadItems(files), { from: "imported" });
  } catch (error) {
    wsImportFailed(error);
  }
}
const wsImportFailed = (error) =>
  ask({
    title: "The import did not work",
    body: String(error?.message || error),
    buttons: [{ label: "Close", value: null, kind: "primary" }],
  });
async function wsImportZip(file) {
  if (file.size > 50e6)
    throw new Error("This zip file is too large to unpack here (over 50 MB).");
  const entries = await unzipFiles(new Uint8Array(await file.arrayBuffer()));
  const items = entries.map(({ path, data }) => ({
    path,
    text: isProbablyText(data) ? decodeText(data) : null,
    size: data.length,
  }));
  await wsImportItems(items, { from: file.name.replace(/\.zip$/i, "") });
}

/* ---------- what will happen, then doing it ---------- */
const wsSkippedList = (skipped) =>
  skipped.length > 0 &&
  make(
    "details",
    { class: "ws-skipped" },
    make("summary", { text: `${plural(skipped.length, "file")} left out` }),
    make(
      "ul",
      { class: "ws-list" },
      ...skipped
        .slice(0, 200)
        .map(({ path, reason }) => make("li", { text: `${path}: ${reason}` })),
      skipped.length > 200 &&
        make("li", { text: `and ${skipped.length - 200} more` }),
    ),
  );
async function wsImportItems(items, { from, skipped: before = [] }) {
  const plan = planImport(items, { existing: state.files });
  const skipped = [...before, ...plan.skipped];
  // A file and a folder with the same name cannot be in one project.
  const files = {};
  const together = { ...state.files };
  for (const [path, text] of Object.entries(plan.files)) {
    const problem = hasFile(together, path) ? null : pathClash(together, path);
    if (problem) skipped.push({ path, reason: problem });
    else files[path] = together[path] = text;
  }
  const paths = Object.keys(files);
  const clashes = paths.filter((path) => hasFile(state.files, path));
  if (!paths.length) {
    await ask({
      title: "Nothing to import",
      body: make(
        "div",
        { class: "stack" },
        make("p", { text: "There is no file in it that can be used here." }),
        wsSkippedList(skipped),
      ),
      buttons: [{ label: "Close", value: null, kind: "primary" }],
    });
    return;
  }
  const answer = await ask({
    title: `Import ${plural(paths.length, "file")}?`,
    body: make(
      "div",
      { class: "stack" },
      clashes.length > 0 &&
        make("p", {
          text: `${plural(clashes.length, "file")} already in this project: ${clashes.slice(0, 5).join(", ")}${clashes.length > 5 ? " and more" : ""}.`,
        }),
      wsSkippedList(skipped),
    ),
    buttons: [
      { label: "Cancel", value: null, kind: "ghost" },
      { label: "Add to a folder", value: "folder" },
      ...(clashes.length
        ? [
            { label: "Keep mine", value: "keep" },
            { label: "Replace", value: "replace", kind: "primary" },
          ]
        : [{ label: "Import", value: "replace", kind: "primary" }]),
    ],
  });
  if (!answer) return;
  let folder = "";
  if (answer === "folder") {
    folder = await wsAskPath({
      title: "Folder for these files",
      value: normalizePath(from) ? from : "imported",
      label: "Import",
      check: wsFolderProblem,
    });
    if (!folder) return;
  }
  // Look at the project as it is now: it may have changed during the questions.
  const next = { ...state.files };
  const added = [];
  let kept = 0;
  for (const path of paths) {
    const to = folder ? `${folder}/${path}` : path;
    const isThere = hasFile(next, to);
    if (isThere ? answer !== "replace" : pathClash(next, to)) kept += 1;
    else {
      next[to] = files[path];
      added.push(to);
    }
  }
  if (!added.length) {
    toast("Your own files were kept. Nothing else was new.");
    return;
  }
  const first =
    added.find((path) => /(^|\/)index\.html$/i.test(path)) ??
    added.find((path) => /(^|\/)readme\.md$/i.test(path)) ??
    added[0];
  wsApply(`Before importing ${from}`, next, {
    active: first,
    message: `Imported ${plural(added.length, "file")}${kept ? `, left ${kept} out` : ""}.`,
  });
  openFile(first);
}

/** "2 rules, 1 agent (uses x/large)": what else a workspace file holds. */
const wsExtrasText = ({ rules, agents, prompts }) => {
  const models = [...new Set(agents.map(({ model }) => model))]
    .filter(Boolean)
    .map((id) => id.slice(0, 80));
  return [
    rules.length && plural(rules.length, "rule"),
    agents.length &&
      plural(agents.length, "agent") +
        (models.length ? ` (uses ${models.join(", ")})` : ""),
    prompts.length && plural(prompts.length, "prompt"),
  ]
    .filter(Boolean)
    .join(", ");
};
/** The import, without the rules that the person has switched off. */
function wsReadWorkspace(raw) {
  const { extras, ...found } = importWorkspace(raw, state);
  const off = panelRulesOff();
  const rules = extras.rules.filter((rule) => !off.includes(rule));
  return { ...found, extras: { ...extras, rules } };
}
async function wsImportWorkspace(raw) {
  if (running.task) {
    toast(`${running.task.label} is still running. Stop it first.`);
    return;
  }
  const { state: next, notes, extras } = wsReadWorkspace(raw);
  const more = wsExtrasText(extras);
  const addThem = make("input", { type: "checkbox" });
  const chats = state.sessions.length;
  const replacesChats = next.sessions !== state.sessions && chats > 0;
  const yes = await ask({
    title: "Replace this project?",
    wide: true,
    body: make(
      "div",
      { class: "stack" },
      make("p", {
        text: `The workspace file has ${plural(Object.keys(next.files).length, "file")} and ${plural(next.sessions.length, "chat")}. They take the place of your ${plural(Object.keys(state.files).length, "file")}${replacesChats ? ` and ${plural(chats, "chat")}` : ""}.`,
      }),
      notes.length > 0 &&
        make(
          "ul",
          { class: "ws-list", id: "wsImportNotes" },
          ...notes.map((note) => make("li", { text: note })),
        ),
      more &&
        make("p", {
          text: `The file also holds ${more}. They tell the model what to do. Yours stay as they are.`,
        }),
      more &&
        make(
          "label",
          { class: "panel-check ws-check" },
          addThem,
          make("span", { text: "Add these too" }),
        ),
    ),
    buttons: [
      { label: "Cancel", value: false },
      { label: "Replace project", value: true, kind: "primary" },
    ],
  });
  if (!yes) return;
  if (running.task) {
    toast(`${running.task.label} is still running. Stop it first.`);
    return;
  }
  snapshot("Before importing a workspace");
  const before = state;
  const take = (wanted) => {
    state = { ...wanted, files: state.files };
    setFiles(wanted.files, { active: wanted.active });
    render();
  };
  const found = wsReadWorkspace(raw);
  const after = addThem.checked
    ? addExtras(found.state, found.extras)
    : found.state;
  take(after);
  switchView("workspace");
  toast("Workspace imported.", {
    action: "Undo",
    run: () => {
      if (running.task) toast("Stop the running task first.");
      else take(wsBeforeImport(before, after));
    },
  });
}

/** The state now, with only what the import changed as it was before. */
function wsBeforeImport(before, after) {
  const mine = (key) =>
    state[key].filter(
      (item) => before[key].includes(item) || !after[key].includes(item),
    );
  const { files, active, pinned, openTabs, pendingDiff, undoStack } = before;
  const { ctx, sessions, sessionId, docs, research } = before;
  const agents = mine("agents");
  const isThere = agents.some(({ name }) => name === state.activeAgent);
  return {
    ...state,
    ...{ files, active, pinned, openTabs, pendingDiff, undoStack },
    ...{ ctx, sessions, sessionId, docs, research },
    rules: mine("rules"),
    prompts: mine("prompts"),
    agents,
    activeAgent: isThere ? state.activeAgent : before.activeAgent,
  };
}

/* ---------- a public GitHub repository ---------- */
/** Fetchers without cookies, key or referrer, that reject with a `status`. */
function wsPublicFetch(signal) {
  const get = async (url) => {
    const response = await fetch(url, {
      signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok)
      throw Object.assign(new Error("Not available"), {
        status: response.status,
      });
    return response;
  };
  return {
    fetchJson: async (url) => (await get(url)).json(),
    fetchText: async (url) => (await get(url)).text(),
  };
}
async function wsImportRepo() {
  const text = await askText("Public GitHub repository", {
    hint: "owner/name or a github.com link",
    label: "Import",
  });
  if (!text) return;
  const repo = parseRepoUrl(text);
  if (!repo) {
    toast("That is not a GitHub repository. Try owner/name.", { long: true });
    return;
  }
  const task = beginTask("Import from GitHub");
  if (!task) return;
  const note = make("p", { role: "status", text: "Looking at the files..." });
  const dialog = make(
    "dialog",
    { class: "ask", "aria-label": "Importing from GitHub" },
    make("h3", { text: `${repo.owner}/${repo.repo}` }),
    note,
    make(
      "div",
      { class: "ask-buttons" },
      make("button", {
        type: "button",
        class: "secondary",
        text: "Stop",
        onclick: () => dialog.close(),
      }),
    ),
  );
  let found = null;
  let failure = null;
  dialog.addEventListener("close", () => {
    if (!found) task.stop();
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  try {
    found = await fetchPublicRepo(repo, {
      ...wsPublicFetch(task.signal),
      onProgress: ({ done, total }) => {
        note.textContent = `${done} of ${plural(total, "file")}`;
      },
    });
  } catch (error) {
    failure = error;
  } finally {
    task.end();
  }
  dialog.close();
  if (task.signal.aborted) {
    toast("The import was stopped. Nothing was changed.");
    return;
  }
  if (failure) {
    await wsImportFailed(failure);
    return;
  }
  // One folder around everything: planImport() removes exactly that one.
  await wsImportItems(
    found.items.map((item) => ({ ...item, path: `repo/${item.path}` })),
    { from: repo.repo, skipped: found.skipped },
  );
}

/** Ask what to import, or start with `files` (an array of File). */
function openImport(files) {
  if (files?.length) return wsImportFiles(wsNamed(files));
  const folders = "webkitdirectory" in document.createElement("input");
  const pick = (options) => () =>
    wsPickFiles(options, (files) => wsImportFiles(wsNamed(files)));
  return openSheet(
    [
      { label: "Files", icon: "file", run: pick({}) },
      folders && {
        label: "A folder",
        icon: "folder",
        run: pick({ folder: true }),
      },
      {
        label: "A zip file",
        icon: "download",
        run: pick({ accept: ".zip,application/zip", multiple: false }),
      },
      {
        label: "A public GitHub repository",
        icon: "branch",
        run: () => wsImportRepo(),
      },
      {
        label: "A ForgePilot workspace",
        detail: "A file made with Export. Replaces this project.",
        icon: "refresh",
        run: () =>
          wsPickFiles(
            { accept: ".json,application/json", multiple: false },
            async ([file]) => {
              try {
                await wsImportWorkspace(await file.text());
              } catch (error) {
                wsImportFailed(error);
              }
            },
          ),
      },
    ].filter(Boolean),
    "Import",
  );
}

/* ---------- dropping files on the workspace ---------- */
/** Folders too, where the browser can look inside them. */
async function wsWalkEntry(entry, out) {
  const ask = (work) => new Promise((resolve, reject) => work(resolve, reject));
  if (out.length >= 5000 || /^(node_modules|\.git)$/.test(entry.name)) return;
  if (entry.isFile)
    out.push({
      file: await ask((yes, no) => entry.file(yes, no)),
      path: entry.fullPath.replace(/^\//, ""),
    });
  else {
    const reader = entry.createReader();
    for (;;) {
      const some = await ask((yes, no) => reader.readEntries(yes, no));
      if (!some.length) return;
      for (const child of some) await wsWalkEntry(child, out);
    }
  }
}
const wsHasFiles = (event) =>
  [...(event.dataTransfer?.types ?? [])].includes("Files");
for (const type of ["dragenter", "dragover"])
  wsRoot.addEventListener(type, (event) => {
    if (!wsHasFiles(event)) return;
    event.preventDefault();
    wsRoot.classList.add("ws-dropping");
  });
wsRoot.addEventListener("dragleave", (event) => {
  if (!wsRoot.contains(event.relatedTarget))
    wsRoot.classList.remove("ws-dropping");
});
wsRoot.addEventListener("drop", async (event) => {
  if (!wsHasFiles(event)) return;
  event.preventDefault();
  wsRoot.classList.remove("ws-dropping");
  // The list is empty after the first await, so read it now.
  const plain = wsNamed(event.dataTransfer.files);
  const entries = [...(event.dataTransfer.items ?? [])]
    .map((item) => item.webkitGetAsEntry?.())
    .filter(Boolean);
  let files = plain;
  if (entries.some((entry) => entry.isDirectory)) {
    files = [];
    try {
      for (const entry of entries) await wsWalkEntry(entry, files);
    } catch (error) {
      wsImportFailed(error);
      return;
    }
  }
  if (files.length) await wsImportFiles(files);
});

/* ---------- export ---------- */
function wsDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = make("a", { href: url, download: name, class: "hidden" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/** Give the person a file: the share sheet on a phone, else a download. */
async function wsSaveFile(name, data, type) {
  const file = new File([data], name, { type });
  if (!wsIsTouch() || !navigator.canShare?.({ files: [file] })) {
    wsDownload(file, name);
    return;
  }
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    if (isAbort(error)) return; // closed without sharing
    // Making the file took too long after the tap: a new tap is needed.
    if (error?.name === "NotAllowedError")
      toast(`${name} is ready.`, {
        action: "Save",
        run: () =>
          navigator.share({ files: [file] }).catch((again) => {
            if (!isAbort(again)) wsDownload(file, name);
          }),
      });
    else wsDownload(file, name);
  }
}
const wsToday = () => new Date().toISOString().slice(0, 10);
function exportWorkspaceFile() {
  return wsSaveFile(
    `forgepilot-workspace-${wsToday()}.json`,
    exportWorkspace(state),
    "application/json",
  );
}
async function exportZip() {
  const entries = Object.entries(state.files);
  if (!entries.length) {
    toast("There are no files to export.");
    return;
  }
  try {
    const bytes = await zipFiles(
      entries.map(([path, data]) => ({ path, data })),
    );
    await wsSaveFile(
      `forgepilot-project-${wsToday()}.zip`,
      bytes,
      "application/zip",
    );
  } catch (error) {
    toast(`The zip could not be made: ${error.message}`, { long: true });
  }
}
