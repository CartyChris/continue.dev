/* Changes: proposals to look through, and restore points to go back to. */
const changesPage = 2000; // lines drawn at a time
const changesUi = { sections: new Map(), points: null, timer: 0 };

const changesNow = (path, files = state.files) =>
  Object.hasOwn(files, path) ? files[path] : null;
/** Lines with their line ends, counted the way diffHunks counts them. */
const changesLines = (text) => (text ?? "").match(/[^\n]*\n|[^\n]+$/g) ?? [];
const changesButton = (text, kind, onclick, props) =>
  make("button", { type: "button", class: kind, text, onclick, ...props });

/* ---------- drawing a diff ---------- */
const changesRow = (type, text) =>
  make("div", {
    class: `changes-row ${type}`,
    text: { add: "+", del: "-" }[type]
      ? `${type === "add" ? "+" : "-"}${approvalCode(text)}`
      : ` ${approvalCode(text)}`,
  });

function changesFold(lines) {
  const button = changesButton(
    `Show ${plural(lines.length, "unchanged line")}`,
    "changes-fold",
    () => {
      const rows = lines
        .slice(0, changesPage)
        .map((line) => changesRow("same", line.replace(/\n$/, "")));
      const rest = lines.slice(changesPage);
      button.replaceWith(...rows, ...(rest.length ? [changesFold(rest)] : []));
    },
  );
  return button;
}

/** `head(hunk)` may give { node, rows }: a line above, and a list to fill. */
function* changesRows(before, after, head) {
  const lines = changesLines(before);
  let at = 0;
  const same = function* (end) {
    const gap = lines.slice(at, end);
    if (gap.length > 6) yield changesFold(gap);
    else
      for (const line of gap) yield changesRow("same", line.replace(/\n$/, ""));
  };
  for (const hunk of diffHunks(before, after)) {
    const from = hunk.oldStart - (hunk.oldLines ? 1 : 0);
    yield* same(from);
    const group = head?.(hunk);
    if (group) yield group.node;
    for (const { type, text } of hunk.lines) {
      const row = changesRow(type, text);
      group?.rows.push(row);
      yield row;
    }
    at = from + hunk.oldLines;
  }
  yield* same(lines.length);
  if (before && after && before.endsWith("\n") !== after.endsWith("\n"))
    yield make("div", {
      class: "changes-row muted",
      text: after.endsWith("\n")
        ? "A line break is added at the end of the file."
        : "The line break at the end of the file goes away.",
    });
}

/** The whole change; only long unchanged parts are folded. */
function changesDiff(before, after, head, drawn = () => {}) {
  const box = make("div", {
    class: "diff changes-diff",
    tabindex: "0",
    role: "group",
    "aria-label": "Changed lines",
  });
  const rows = changesRows(before, after, head);
  let next = rows.next();
  const draw = () => {
    for (let i = 0; i < changesPage && !next.done; i += 1) {
      box.append(next.value);
      next = rows.next();
    }
    drawn();
    if (next.done) return;
    const more = changesButton(
      `Show the next ${changesPage.toLocaleString("en-US")} lines`,
      "changes-fold",
      () => {
        more.remove();
        draw();
      },
    );
    box.append(more);
  };
  draw();
  return box;
}

/* ---------- proposals ---------- */
/** A code block always ends in \n; keep the file's own line ends instead. */
function changesFit(text, before) {
  if (!before) return text;
  let fitted = text;
  if (/\n$/.test(before)) fitted = fitted.replace(/([^\n])$/, "$1\n");
  else fitted = fitted.replace(/\r?\n$/, "");
  return before.includes("\r\n") && !/(^|[^\r])\n/.test(before)
    ? fitted.replace(/\r?\n/g, "\r\n")
    : fitted;
}

/** Puts a proposal next to those that wait; false when it changes nothing. */
function changesOffer(path, content, label, before = changesNow(path)) {
  const after = changesFit(content, before);
  const accepted = diffHunks(before, after).map((hunk) => hunk.id);
  if (!accepted.length) return false;
  const others = (state.pendingDiff?.files ?? []).filter(
    (file) => file.path !== path,
  );
  const files = [...others, { path, before, after, accepted }];
  state = {
    ...state,
    pendingDiff: {
      label: others.length
        ? `changes to ${files.length} files`
        : label || `change to ${approvalName(path)}`,
      files,
    },
  };
  changesSay("");
  render("changes");
  return true;
}

function changesOpen() {
  switchView("workspace");
  // The chat covers the workspace on small screens only.
  if (!matchMedia("(min-width: 1100px)").matches) openAssistant(false);
  $("#changesCard")?.scrollIntoView({ block: "start" });
}

/** Review `content` as the new text of `path`. False when there is nothing to. */
function proposeChange({ path, content, label }) {
  const clean = normalizePath(path);
  const clash = hasFile(state.files, path)
    ? null
    : pathClash(state.files, path);
  if (clash) {
    toast(clash, { long: true });
    return false;
  }
  if (!changesOffer(clean, String(content), label)) {
    toast(`${approvalName(clean)} already looks like this.`);
    return false;
  }
  changesOpen();
  return true;
}

function changesAccept(path, accepted) {
  const files = state.pendingDiff.files.map((file) =>
    file.path === path ? { ...file, accepted } : file,
  );
  state = { ...state, pendingDiff: { ...state.pendingDiff, files } };
  render("changes");
}

/**
 * The accepted parts put into `now`, the file's present text. Null when a line
 * of such a part, or one next to it, changed since the proposal was made.
 */
function changesMerge({ before, after, accepted }, now) {
  if (now === before) return applyHunks(before, after, accepted);
  if (now === null || before === null) return null;
  const moved = new Map();
  for (const { type, oldLine, newLine } of diffLines(before, now))
    if (type === "same") moved.set(oldLine, newLine);
  const fresh = changesLines(after);
  let lines = changesLines(now);
  // From the end, so that the line numbers above stay right.
  for (const hunk of diffHunks(before, after).reverse()) {
    if (!accepted.includes(hunk.id)) continue;
    const from = moved.get(hunk.oldStart);
    if (!from) return null;
    for (let i = 1; i < hunk.oldLines; i += 1)
      if (moved.get(hunk.oldStart + i) !== from + i) return null;
    lines = [
      ...lines.slice(0, from - 1),
      ...fresh.slice(hunk.newStart - 1, hunk.newStart - 1 + hunk.newLines),
      ...lines.slice(from - 1 + hunk.oldLines),
    ];
  }
  return lines.join("");
}

function changesApply() {
  const pending = state.pendingDiff;
  if (!pending) return;
  const chosen = pending.files.filter((file) => file.accepted.length);
  const texts = chosen.map((file) => changesMerge(file, changesNow(file.path)));
  if (texts.includes(null)) {
    render("changes");
    toast("Nothing was applied: a file changed since. See the note above it.");
    return;
  }
  if (!chosen.length) return;
  snapshot(`Before: ${pending.label}`);
  const point = state.checkpoints.at(-1)?.id;
  const next = chosen.reduce(
    (files, { path }, i) => withFile(files, path, texts[i]),
    state.files,
  );
  state = { ...state, pendingDiff: null };
  setFiles(next, { active: chosen.at(-1).path });
  render("changes");
  $("#undoDiff")?.focus();
  buzz(20);
  toast(`Changed ${plural(chosen.length, "file")}.`, {
    action: "Undo",
    run: () => changesRestore(point),
  });
  if (state.settings.autoTest) changesCheck(chosen.map(({ path }) => path));
}
async function changesCheck(paths) {
  const found = [];
  for (const path of paths)
    found.push(`${approvalName(path)}: ${await checkFile(path)}`);
  changesSay(found.join("\n"));
}

function changesDiscard() {
  const old = state.pendingDiff;
  state = { ...state, pendingDiff: null };
  render("changes");
  toast("The proposal is gone.", {
    action: "Undo",
    run: () => {
      state = { ...state, pendingDiff: old };
      render("changes");
    },
  });
}

/* ---------- a proposal on screen ---------- */
function changesSection({ path, before, after }) {
  const groups = new Map();
  const entry = () => state.pendingDiff.files.find((f) => f.path === path);
  const choose = (id, yes) => {
    const ids = new Set(entry().accepted);
    ids[yes ? "add" : "delete"](id);
    changesAccept(
      path,
      [...ids].sort((a, b) => a - b),
    );
  };
  const paint = () => {
    const { accepted } = entry();
    for (const [id, { yes, no, rows }] of groups) {
      const taken = accepted.includes(id);
      yes.setAttribute("aria-pressed", String(taken));
      no.setAttribute("aria-pressed", String(!taken));
      for (const row of rows) row.classList.toggle("rejected", !taken);
    }
  };
  const head = ({ id, oldStart, oldLines }) => {
    const yes = changesButton("Accept", "changes-pick", () => choose(id, true));
    const no = changesButton("Reject", "changes-pick", () => choose(id, false));
    const last = oldStart + oldLines - 1;
    const where = !oldLines
      ? "New lines"
      : last > oldStart
        ? `Lines ${oldStart} to ${last}`
        : `Line ${oldStart}`;
    const node = make(
      "div",
      { class: "changes-hunk", role: "group", "aria-label": where },
      make("span", { class: "muted", text: where }),
      yes,
      no,
    );
    const group = { node, yes, no, rows: [] };
    groups.set(id, group);
    return group;
  };

  const { added, removed } = diffStat(before, after);
  const total = changesLines(before).length;
  const note = make("p", { class: "changes-note" });
  const again = changesButton("Compare again", "secondary", () => {
    if (!changesOffer(path, after, state.pendingDiff.label)) {
      const files = state.pendingDiff.files.filter((f) => f.path !== path);
      state = {
        ...state,
        pendingDiff: files.length ? { ...state.pendingDiff, files } : null,
      };
      render("changes");
    }
  });
  const stale = make("div", { class: "hidden" }, note, again);
  const node = make(
    "section",
    { class: "changes-file" },
    make(
      "div",
      { class: "changes-name" },
      make("strong", { text: approvalName(path) }),
      make("span", {
        class: "badge",
        text: `${before === null ? "New file " : ""}+${added} -${removed}`,
      }),
    ),
    total > 20 &&
      removed > total / 2 &&
      added < removed / 2 &&
      make("p", {
        class: "changes-note",
        text: "This removes most of the file. Check that the new text is not just a part of it.",
      }),
    stale,
    changesDiff(before, after, head, paint),
  );
  const update = () => {
    paint();
    const now = changesNow(path);
    stale.classList.toggle("hidden", now === before);
    if (now === before) return;
    if (now === after) note.textContent = "The file already looks like this.";
    else if (now === null)
      note.textContent = "The file was deleted, so this no longer fits.";
    else if (changesMerge(entry(), now) === null)
      note.textContent =
        "The file changed since, and this no longer fits it. Compare again to see what it would do now.";
    else
      note.textContent =
        "The file changed since. Your edits stay when you apply this.";
  };
  return { before, after, node, update };
}

/** One line in the card, with buttons: [{ label, run }]. */
function changesSay(text, actions = []) {
  const line = $("#changesStatus");
  if (!line) return;
  line.replaceChildren(
    ...(text ? [make("p", { text })] : []),
    ...actions.map(({ label, run }) => changesButton(label, "secondary", run)),
  );
}

function changesBuild(card) {
  card.classList.add("card", "changes-card");
  const points = make(
    "details",
    { id: "restorePoints" },
    make("summary", { id: "restoreCount" }),
    make("div", { class: "stack", id: "restoreList" }),
  );
  points.addEventListener("toggle", () => render("changes"));
  card.append(
    make(
      "header",
      {},
      make("span", { text: "Changes" }),
      changesButton("Undo last change", "ghost", undoLastChange, {
        id: "undoDiff",
      }),
    ),
    make(
      "div",
      { class: "changes-body stack" },
      make("div", { id: "changesStatus", role: "status" }),
      make("p", {
        class: "muted",
        id: "changesEmpty",
        text: "Changes that the assistant suggests show up here, so you can look before they are made.",
      }),
      make("div", { id: "diffBox", class: "stack" }),
      make(
        "div",
        { class: "changes-actions", id: "changesActions" },
        changesButton("Discard", "secondary", changesDiscard, {
          id: "rejectDiff",
        }),
        changesButton(
          "Accept all",
          "secondary",
          () => {
            for (const { path, before, after } of state.pendingDiff.files)
              changesAccept(
                path,
                diffHunks(before, after).map((hunk) => hunk.id),
              );
          },
          { id: "acceptAll" },
        ),
        changesButton("Apply", "primary", changesApply, { id: "acceptDiff" }),
      ),
      points,
      changesButton("Save restore point", "secondary", () => {
        const count = state.checkpoints.length;
        const newest = state.checkpoints.at(-1);
        snapshot("Saved by you");
        const saved = !count || state.checkpoints.at(-1) !== newest;
        toast(
          saved
            ? "Restore point saved."
            : "Nothing changed since the last restore point.",
        );
      }),
    ),
  );
}

renderers.changes = () => {
  const card = $("#changesCard");
  if (!card) return;
  if (!card.firstElementChild) changesBuild(card);
  const files = state.pendingDiff?.files ?? [];
  const sections = new Map();
  for (const file of files) {
    const old = changesUi.sections.get(file.path);
    const same = old?.before === file.before && old?.after === file.after;
    sections.set(file.path, same ? old : changesSection(file));
  }
  const nodes = [...sections.values()].map((section) => section.node);
  const box = $("#diffBox");
  if (
    nodes.length !== box.children.length ||
    nodes.some((node, i) => node !== box.children[i])
  )
    box.replaceChildren(...nodes);
  changesUi.sections = sections;
  let all = 0;
  for (const section of sections.values()) {
    section.update();
    section.hunks ??= diffHunks(section.before, section.after).length;
    all += section.hunks;
  }
  const taken = files.reduce((sum, file) => sum + file.accepted.length, 0);
  $("#changesEmpty").classList.toggle("hidden", files.length > 0);
  $("#changesActions").classList.toggle("hidden", !files.length);
  $("#acceptAll").classList.toggle("hidden", taken === all);
  $("#acceptDiff").disabled = !taken;
  $("#acceptDiff").textContent =
    taken === all
      ? `Apply ${plural(all, "change")}`
      : `Apply ${taken} of ${plural(all, "change")}`;
  changesDrawPoints();
};
// Typing changes a file on every key; what is shown here can follow later.
when("files", () => {
  clearTimeout(changesUi.timer);
  changesUi.timer = setTimeout(() => render("changes"), 300);
});

/* ---------- restore points ---------- */
function changesDrawPoints() {
  const points = state.checkpoints;
  $("#undoDiff").disabled = !points.length;
  $("#restoreCount").textContent = `Restore points (${points.length})`;
  const drawn = changesUi.points;
  if (
    !$("#restorePoints").open ||
    (drawn?.points === points && drawn.files === state.files)
  )
    return;
  changesUi.points = { points, files: state.files };
  $("#restoreList").replaceChildren(
    ...[...points].reverse().map(({ id, label, at }) => {
      const count = checkpointChanges(state, id).length;
      return make(
        "div",
        { class: "cardlet restore-point" },
        make("strong", { text: label || "Restore point" }),
        make("p", {
          class: "muted",
          text: `${changesTime(at)}, ${count ? `${plural(count, "file")} changed since` : "same as now"}`,
        }),
        make(
          "div",
          { class: "row" },
          changesButton("View", "secondary", () => changesShow(id), {
            "aria-label": `View ${label}`,
          }),
          changesButton("Restore", "secondary", () => changesAskRestore(id), {
            "aria-label": `Restore ${label}`,
          }),
        ),
      );
    }),
  );
}
const changesTime = (at) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Puts all files back; the present ones become a restore point first. */
function changesRestore(id) {
  const next = restoreCheckpoint(state, id);
  if (next === state) {
    toast("That restore point is no longer kept.");
    return;
  }
  state = { ...state, checkpoints: next.checkpoints };
  setFiles(next.files);
  render("changes");
  buzz(12);
  toast("The files are back as they were.");
}
/** What a file holds, in short: enough to see that it is another text. */
function changesMark(path, files) {
  const text = changesNow(path, files);
  if (text === null) return "none";
  let hash = 0;
  for (let i = 0; i < text.length; i += 1)
    hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return `${text.length}:${hash}`;
}
/** The files of an agent run (see agentUiTellChanges) that can be put back. */
function changesLeft({ point, files }) {
  const then = checkpointFiles(state, point);
  if (!then) return [];
  return files.filter(([path]) => changesNow(path) !== changesNow(path, then));
}
/** Puts back only what an agent run changed. */
async function changesUndoRun(run) {
  const then = checkpointFiles(state, run.point);
  if (!then) {
    toast("That restore point is no longer kept.");
    return;
  }
  let back = changesLeft(run);
  const edited = back.filter(([path, mark]) => changesMark(path) !== mark);
  if (edited.length) {
    const names = edited.map(([path]) => approvalName(path)).join(", ");
    const answer = await ask({
      title: "These files were changed since",
      body: `${names}\n\nPutting them back also takes away what was changed after the agent, or in between.`,
      buttons: [
        { label: "Cancel", value: null },
        edited.length < back.length && {
          label: "Leave my changes",
          value: "leave",
        },
        { label: "Put back", value: "all", kind: "primary danger" },
      ].filter(Boolean),
    });
    if (!answer) return;
    if (answer === "leave")
      back = back.filter((file) => !edited.includes(file));
  }
  if (!back.length) {
    toast("The files are already as they were.");
    return;
  }
  snapshot("Before undo");
  const next = back.reduce((all, [path]) => {
    const text = changesNow(path, then);
    return text === null ? withoutFile(all, path) : withFile(all, path, text);
  }, state.files);
  setFiles(next);
  render("changes");
  buzz(12);
  toast("The files are back as they were.");
}
async function changesAskRestore(id) {
  const point = state.checkpoints.find((c) => c.id === id);
  if (!point) return;
  const count = checkpointChanges(state, id).length;
  const yes = await askConfirm(
    "Go back to this restore point?",
    `${plural(count, "file")} will be as on ${changesTime(point.at)}. How the files are now is saved as a restore point first.`,
    "Restore",
  );
  if (yes) changesRestore(id);
}
/** Goes back to the newest restore point that differs; again brings it back. */
function undoLastChange() {
  const point = state.checkpoints.findLast(
    ({ id }) => checkpointChanges(state, id).length,
  );
  if (point) changesRestore(point.id);
  else toast("There is nothing to undo.");
}

/** What changed since a restore point, with a patch to copy. */
async function changesShow(id) {
  const then = checkpointFiles(state, id);
  if (!then) {
    toast("That restore point is no longer kept.");
    return;
  }
  const now = state.files;
  const words = { added: "New", deleted: "Deleted", modified: "Changed" };
  const files = checkpointChanges(state, id).map(({ path, status }) => ({
    path,
    status,
    before: changesNow(path, then),
    after: changesNow(path, now),
  }));
  const body = make("div", { class: "stack changes-view" });
  files.forEach(({ path, status, before, after }, i) => {
    const { added, removed } = diffStat(before, after);
    const file = make(
      "details",
      { class: "changes-file" },
      make(
        "summary",
        {},
        make("strong", { text: approvalName(path) }),
        make("span", {
          class: "badge",
          text: `${words[status]} +${added} -${removed}`,
        }),
      ),
    );
    const draw = () => {
      if (!file.querySelector(".diff")) file.append(changesDiff(before, after));
    };
    file.addEventListener("toggle", draw);
    if (i < 5) {
      file.open = true;
      draw();
    }
    body.append(file);
  });
  const copy = changesButton("Copy patch", "secondary", async () => {
    const patch = files
      .map(({ path, before, after }) => unifiedPatch(path, before, after))
      .join("");
    try {
      await navigator.clipboard.writeText(patch);
      copy.textContent = "Copied";
    } catch (_) {
      const field = make("textarea", {
        class: "ask-field",
        rows: "6",
        readonly: true,
        "aria-label": "The patch, to copy by hand",
      });
      field.value = patch;
      copy.replaceWith(field);
      field.focus();
      field.select();
    }
  });
  body.prepend(files.length ? copy : make("p", { text: "Nothing changed." }));
  const answer = await ask({
    title: "Changes since this restore point",
    body,
    wide: true,
    buttons: [
      ...(files.length ? [{ label: "Restore", value: "restore" }] : []),
      { label: "Close", value: null, kind: "primary" },
    ],
  });
  if (answer === "restore") await changesAskRestore(id);
}

/* ---------- asking a model to rewrite one file ---------- */
/** The new text in an answer, or null when it is not one complete file. */
function changesFileFrom(text, path, before) {
  const blocks = extractCodeBlocks(text);
  // Code blocks inside the file can look like the end of the answer.
  if (/\.(md|mdx|markdown)$/i.test(path) || /^\s*(```|~~~)/m.test(before)) {
    const whole = /^(`{3,}|~{3,})[^\n]*\n([^]*\n)\1\s*$/.exec(text.trim());
    if (whole) return whole[2];
    if (blocks.length > 1) return null;
  }
  const complete = blocks.length > 0 && blocks.every((block) => block.closed);
  return complete ? singleFileFrom(text) : null;
}

const changesTicks = (text) =>
  Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1;
/** Text of a file as a code block, whatever is in it. */
function changesBlock(path, text) {
  const fence = "`".repeat(changesTicks(text));
  return `${fence}${languageOf(path)}\n${text}${/\n$/.test(text) ? "" : "\n"}${fence}`;
}
function changesRequest(path, before, instruction, selection) {
  const parts = [
    before === null
      ? `Write the new file ${path}.`
      : `The file to rewrite is ${path}. This is all of it:\n${changesBlock(path, before)}`,
  ];
  if (selection?.text && selection.path === path) {
    const { text, from, to } = selection;
    const line = (at) => before.slice(0, at).split("\n").length;
    // The file may have changed since the text was selected.
    const where =
      before?.slice(from, to) === text
        ? ` (from line ${line(from)} to line ${line(Math.max(from, to - 1))})`
        : "";
    parts.push(
      `Change only the selected part${where} and keep the rest as it is:\n${changesBlock(path, text)}`,
    );
  }
  parts.push(
    `Reply with the complete new text of ${path} in one code block fenced with ${changesTicks(before ?? "")} backticks.`,
  );
  const extra = parts.join("\n\n");
  return typeof instruction === "string"
    ? `${instruction}\n\n${extra}`
    : [...instruction, { type: "text", text: extra }];
}

/**
 * Asks the model for a new text of `path` and opens the review. The answer is
 * only offered when it is a complete file. `instruction` is text, or a message
 * with images. Resolves to true when there is something to review.
 */
async function editFileWithAI(path, instruction, options = {}) {
  const { selection, provider, reply, task: given } = options;
  const clean = normalizePath(path);
  const name = approvalName(clean ?? "");
  const refuse = (message, partial = "", actions = [], cost = 0) => {
    changesSay(message, actions);
    // The chat has its own Try again.
    if (reply)
      reply.fail(message, partial, {
        cost,
        counted: true,
        buttons: actions.filter(({ label }) => label !== "Try again"),
      });
    else toast(message, { long: true });
    return false;
  };
  if (clean === null) return refuse("Open a file first, then ask for an edit.");
  if (!reply && overBudget())
    return refuse("This chat reached your spend limit.", "", [
      { label: "Open Settings", run: () => switchView("settings") },
    ]);

  const before = changesNow(clean);
  const messages = [
    { role: "system", content: systemPrompt("edit") },
    {
      role: "user",
      content: changesRequest(clean, before, instruction, selection),
    },
  ];
  // Shortening the file to fit would lose the part that was left out.
  if (messageTokens(messages) > contextBudget(provider))
    return refuse(
      `${name} is too long for this model with your context size. Pick a model with more room, or ask for the change in agent mode.`,
    );

  const task = given ?? beginTask("The edit");
  if (!task) return false;
  const session = agentUiSession(reply);
  const again = () =>
    editFileWithAI(clean, instruction, { selection, provider });
  try {
    changesSay(`Writing a new version of ${name}…`, [
      { label: "Stop", run: () => task.stop() },
    ]);
    const answer = await callModel({
      messages,
      provider,
      signal: task.signal,
      onText: (delta) => reply?.text(delta),
      onReasoning: (delta) => reply?.reasoning(delta),
      chat: session?.id,
    });
    const { text, cost, model } = answer;
    const content = changesFileFrom(text, clean, before ?? "");
    const cut = answer.finishReason === "length";
    const bad = cut || content === null || (before?.trim() && !content.trim());
    if (bad)
      return refuse(
        cut
          ? `The answer was cut off before ${name} was complete, so nothing was changed.`
          : `The answer did not hold a complete file, so ${name} was not changed.`,
        text,
        [
          { label: "Try again", run: again },
          ...(changesMoreRoom(model)
            ? [
                {
                  label: "Raise the answer limit",
                  run: () => changesRaise(again),
                },
              ]
            : []),
        ],
        cost,
      );
    const typed = reply ? agentUiAsked(session) : instruction;
    const label = titleFrom(typeof typed === "string" ? typed : clean);
    const offered = changesOffer(clean, content, label, before);
    const message = offered
      ? `Here is a new version of ${name}. Look through the changes in the workspace, then apply them.`
      : `The model suggests no changes to ${name}.`;
    if (!offered) changesSay(message);
    reply?.finish({
      ...{ text: message, cost, model, counted: true },
      ...{ stopped: false, tools: [] },
    });
    if (offered) changesOpen();
    return offered;
  } catch (error) {
    if (!isAbort(error) && !task.signal.aborted)
      return refuse(
        error.message,
        error.partial,
        [{ label: "Try again", run: again }],
        error.cost,
      );
    changesSay("Stopped. Nothing was changed.");
    reply?.finish({
      text: error.partial ?? "",
      cost: error.cost,
      counted: true,
      model: modelFor(provider),
      stopped: true,
      tools: [],
    });
    return false;
  } finally {
    if (!given) task.end();
  }
}
/** Twice the answer limit, or 0 when `model` cannot write longer answers. */
function changesMoreRoom(model) {
  const { maxTokens } = state.settings;
  const more = Math.min(1e6, maxTokens * 2);
  const limit = (wanted) => answerLimit(wanted, modelInfo(model));
  return limit(more) > limit(maxTokens) ? more : 0;
}
function changesRaise(again) {
  const maxTokens = Math.min(1e6, state.settings.maxTokens * 2);
  state = { ...state, settings: { ...state.settings, maxTokens } };
  save();
  render("settings");
  toast(`Answers may now be ${maxTokens.toLocaleString("en-US")} tokens long.`);
  return again();
}
