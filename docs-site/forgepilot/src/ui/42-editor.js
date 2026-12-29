/* Workspace: the editor. A plain textarea does the editing. The colours, line
   numbers and find marks are layers behind it with exactly the same text. */
const wsArea = $("#editor");
const wsEditor = {
  path: "", // the file in the textarea
  text: "", // that file as it is in the project
  eol: "\n",
  spots: new Map(), // path -> { start, end, top, left }
  drawn: null,
  numbered: 0,
  timer: 0,
  tabFree: false, // the next Tab leaves the editor
};
const wsBigFile = 100000;
const wsPad = 14; // the same as --ws-pad in 40-workspace.css
const wsPlainText = (text) => text.replace(/\r\n?/g, "\n");

/* ---------- which file is shown ---------- */
function wsKeepSpot() {
  if (!wsEditor.path || currentView !== "workspace") return;
  wsEditor.spots.set(wsEditor.path, {
    start: wsArea.selectionStart,
    end: wsArea.selectionEnd,
    top: wsArea.scrollTop,
    left: wsArea.scrollLeft,
  });
}
function wsMoveSpot(from, to) {
  wsKeepSpot();
  const spot = wsEditor.spots.get(from);
  wsEditor.spots.delete(from);
  if (spot) wsEditor.spots.set(to, spot);
  if (wsEditor.path === from) wsEditor.path = to;
}
function wsScrollToSpot() {
  const spot = wsEditor.spots.get(wsEditor.path);
  wsArea.scrollTop = spot?.top ?? 0;
  wsArea.scrollLeft = spot?.left ?? 0;
}
/** Bring the textarea up to date with the project. */
function wsLoadEditor() {
  const path = hasFile(state.files, state.active) ? state.active : "";
  const text = path ? state.files[path] : "";
  if (path === wsEditor.path && text === wsEditor.text) return;
  const plain = wsPlainText(text);
  if (path === wsEditor.path) {
    // Changed by something else: replace only the part that differs, so the
    // caret stays with its text.
    const old = wsArea.value;
    const most = Math.min(old.length, plain.length);
    let from = 0;
    while (from < most && old[from] === plain[from]) from += 1;
    let same = 0;
    while (
      same < most - from &&
      old[old.length - 1 - same] === plain[plain.length - 1 - same]
    )
      same += 1;
    wsArea.setRangeText(
      plain.slice(from, plain.length - same),
      from,
      old.length - same,
      "preserve",
    );
  } else {
    wsKeepSpot();
    for (const known of wsEditor.spots.keys())
      if (!hasFile(state.files, known)) wsEditor.spots.delete(known);
    wsEditor.path = path;
    wsArea.value = plain;
    const spot = wsEditor.spots.get(path);
    wsArea.setSelectionRange(spot?.start ?? 0, spot?.end ?? 0);
    wsScrollToSpot();
    wsDropGhost();
    wsFollowPreview();
  }
  wsEditor.text = text;
  wsEditor.eol = text.includes("\r\n") ? "\r\n" : "\n";
}
/** The person changed the text: put it in the project, redraw around it. */
function wsEditorChanged() {
  const { path, eol } = wsEditor;
  if (!path || !hasFile(state.files, path)) return;
  const { value } = wsArea;
  const text = eol === "\n" ? value : value.replaceAll("\n", eol);
  if (text === wsEditor.text) return;
  wsEditor.text = text;
  wsDropGhost();
  setFiles(withFile(state.files, path, text));
  wsAskGhostSoon();
}

/* ---------- drawing ---------- */
renderers.editor = () => {
  wsLoadEditor();
  const { path } = wsEditor;
  wsArea.disabled = !path;
  $("#wsNone").classList.toggle("hidden", Boolean(path));
  $("#fileDetails").classList.toggle("hidden", !path);
  $("#aiEditBtn").disabled = !path;
  const runs = /\.m?js$/i.test(path);
  const label = wsIsTest(path) ? "Run these tests" : "Run this file";
  $("#wsRun").classList.toggle("hidden", !runs);
  $("#wsRun").setAttribute("aria-label", label);
  $("#wsRun").title = label;
  wsDrawTabs();
  wsDrawSuggestButton();
  clearTimeout(wsEditor.timer);
  if (wsArea.value.length < 30000) wsDraw();
  else wsEditor.timer = setTimeout(wsDraw, 60);
};
function wsDrawTabs() {
  const bar = $("#wsTabs");
  const tabs = wsTabPaths();
  const sign = JSON.stringify([tabs, state.active]);
  if (bar.dataset.sign === sign) return;
  bar.dataset.sign = sign;
  const names = tabs.map(wsBaseName);
  const had = bar.contains(document.activeElement);
  bar.replaceChildren(
    ...tabs.map((path, index) => {
      const active = path === state.active;
      const twice =
        names.indexOf(names[index]) !== names.lastIndexOf(names[index]);
      const name = twice ? path.split("/").slice(-2).join("/") : names[index];
      return make(
        "span",
        { class: `ws-tab${active ? " active" : ""}` },
        make("button", {
          type: "button",
          class: "ws-tab-name",
          title: path,
          "data-tab": path,
          "aria-current": active ? "true" : null,
          text: name,
        }),
        make(
          "button",
          {
            type: "button",
            class: "ws-tab-close",
            "aria-label": `Close ${path}`,
            "data-close": path,
          },
          icon("close"),
        ),
      );
    }),
  );
  const current = $(".active", bar);
  current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  if (had) (current?.firstElementChild ?? $("#wsFilesOpen")).focus();
}
/** Coloured text cut into lines, so wrapped lines can carry a number. */
const wsLines = (html) =>
  html
    .replace(
      /(<span class="[^"]*">)([^<]*)<\/span>/g,
      (_, open, inner) =>
        `${open}${inner.replaceAll("\n", `</span>\n${open}`)}</span>`,
    )
    .split("\n")
    .map((line) => `<div class="ws-line">${line}</div>`)
    .join("");
function wsDraw() {
  const { path } = wsEditor;
  const { value } = wsArea;
  const { wrap, syntax, fontSize } = state.settings;
  const size = wsIsTouch() ? Math.max(16, fontSize) : fontSize;
  const small = value.length <= wsBigFile;
  const colour = Boolean(path) && syntax && small;
  const numbers = wrap && small; // in the text layer; otherwise in the gutter
  const count = value.split("\n").length;
  const box = $("#wsEditorBox");
  box.style.setProperty("--ws-font", `${size}px`);
  box.style.setProperty("--ws-line", `${wsLineHeight()}px`);
  box.style.setProperty("--ws-digits", String(count).length);
  box.classList.toggle("ws-wrap", wrap);
  box.classList.toggle("ws-numbered", numbers);
  wsArea.setAttribute("wrap", wrap ? "soft" : "off");
  const layer = $("#editorHl");
  const show = Boolean(path) && (colour || numbers);
  layer.classList.toggle("hidden", !show);
  wsArea.classList.toggle("transparent", show);
  const drawn = show ? `${colour}|${numbers}|${path}|${value}` : null;
  if (drawn !== wsEditor.drawn) {
    wsEditor.drawn = drawn;
    if (!show) layer.replaceChildren();
    else {
      const html = colour ? highlightCode(value, languageOf(path)) : esc(value);
      // The extra line end keeps a last empty line as tall as in the textarea.
      layer.innerHTML = numbers ? wsLines(html) : `${html}\n`;
    }
  }
  const inGutter = path && !wrap ? count : 0;
  if (inGutter !== wsEditor.numbered) {
    wsEditor.numbered = inGutter;
    $("#wsGutter").textContent = Array.from(
      { length: inGutter },
      (_, i) => i + 1,
    ).join("\n");
  }
  wsFindRefresh();
  wsDrawFacts(count);
  wsDrawPosition();
  wsSyncLayers();
}
const wsLineHeight = () => {
  const { fontSize } = state.settings;
  return Math.round((wsIsTouch() ? Math.max(16, fontSize) : fontSize) * 1.6);
};
/** Move the layers with the textarea. A transform has no end to stop at, so
    they stay together where scroll bars make the two sizes differ. */
function wsSyncLayers() {
  const { scrollTop, scrollLeft, clientWidth } = wsArea;
  const move = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
  const width = state.settings.wrap && clientWidth ? `${clientWidth}px` : "";
  for (const layer of [$("#editorHl"), $("#wsMarks")]) {
    layer.style.transform = move;
    layer.style.width = width;
  }
  $("#wsGutter").style.transform = `translateY(${-scrollTop}px)`;
}
function wsDrawFacts(count) {
  const { path, text } = wsEditor;
  $("#activePath").textContent = path;
  if (!path) return;
  const bytes = text.length;
  const size =
    bytes < 1000
      ? plural(bytes, "character")
      : `${tokenText(bytes)} characters`;
  $("#wsFacts").textContent =
    `${plural(count, "line")}, ${size}, about ${tokenText(estimateTokens(text))} tokens in a chat`;
  const problems = wsProblems.filter(
    (item) => item.path === path && item.source === "check",
  );
  const box = $("#wsCheckResult");
  if (box.dataset.path !== path) {
    box.dataset.path = path;
    box.textContent = problems.map(wsProblemText).join("\n");
  }
}
function wsDrawPosition() {
  const button = $("#wsPosition");
  button.disabled = !wsEditor.path;
  if (!wsEditor.path) {
    button.textContent = "";
    return;
  }
  const before = wsArea.value.slice(0, wsArea.selectionStart);
  const line = before.split("\n").length;
  const column = before.length - before.lastIndexOf("\n");
  button.textContent = `Line ${line}, column ${column}`;
}

/* ---------- changing text so that undo keeps working ---------- */
function wsReplaceRange(from, to, text) {
  const { value } = wsArea;
  if (value.slice(from, to) === text) return;
  const wanted = value.slice(0, from) + text + value.slice(to);
  wsArea.focus({ preventScroll: true });
  wsArea.setSelectionRange(from, to);
  // execCommand works on whatever has the focus, so be sure that it is this.
  if (document.activeElement === wsArea) {
    try {
      if (text) document.execCommand("insertText", false, text);
      else document.execCommand("delete");
    } catch (_) {
      // not supported here
    }
  }
  if (wsArea.value === value) wsArea.setRangeText(text, from, to, "end");
  else if (wsArea.value !== wanted) {
    wsArea.value = wanted;
    wsArea.setSelectionRange(from + text.length, from + text.length);
  }
  wsEditorChanged();
}
/** Put text at the caret of the open file (from a chat answer, or a key). */
function insertAtCursor(text) {
  if (!wsEditor.path) {
    toast("Open a file first, then insert.");
    return;
  }
  const plain = wsPlainText(text);
  wsReplaceRange(wsArea.selectionStart, wsArea.selectionEnd, plain);
  if (currentView !== "workspace")
    toast(`Inserted into ${wsEditor.path}.`, {
      action: "Show",
      run: () => openFile(wsEditor.path),
    });
}
/** What is selected, with places counted in the file's own text. */
function currentSelection() {
  const { path, eol } = wsEditor;
  const { value, selectionStart, selectionEnd } = wsArea;
  if (!path || selectionStart === selectionEnd) return null;
  const inFile = (part) => part.replaceAll("\n", eol);
  const from = inFile(value.slice(0, selectionStart)).length;
  const text = inFile(value.slice(selectionStart, selectionEnd));
  return { path, text, from, to: from + text.length };
}
const wsIndentUnit = () => (/^\t/m.test(wsArea.value) ? "\t" : "  ");
function wsIndent(outwards) {
  const { value, selectionStart: start, selectionEnd: end } = wsArea;
  const unit = wsIndentUnit();
  if (!outwards && !value.slice(start, end).includes("\n")) {
    wsReplaceRange(start, end, unit);
    return;
  }
  const from = value.lastIndexOf("\n", start - 1) + 1;
  // A selection that ends at the start of a line does not include that line.
  const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const next = value.indexOf("\n", last);
  const to = next < 0 ? value.length : next;
  const lines = value.slice(from, to).split("\n");
  const changed = lines.map((line) =>
    outwards ? line.replace(/^(\t| {1,2})/, "") : line && unit + line,
  );
  const text = changed.join("\n");
  const first = changed[0].length - lines[0].length;
  const grown = text.length - (to - from);
  wsReplaceRange(from, to, text);
  wsArea.setSelectionRange(
    Math.max(from, start + first),
    Math.max(from, end + grown),
  );
}
function wsNewLine() {
  const { value, selectionStart: start, selectionEnd: end } = wsArea;
  const line = value.slice(value.lastIndexOf("\n", start - 1) + 1, start);
  wsReplaceRange(start, end, `\n${/^[ \t]*/.exec(line)[0]}`);
}

/* ---------- going to a place ---------- */
/** How far down the text a place is, in pixels, without the scrolling. */
function wsTopOf(offset) {
  const line = wsArea.value.slice(0, offset).split("\n").length - 1;
  const row = state.settings.wrap && $("#editorHl").children[line];
  return row ? row.offsetTop : wsPad + line * wsLineHeight();
}
function wsShowRange(from, to) {
  wsArea.setSelectionRange(from, to);
  const top = wsTopOf(from);
  const height = wsArea.clientHeight;
  if (
    top < wsArea.scrollTop ||
    top + wsLineHeight() * 2 > wsArea.scrollTop + height
  )
    wsArea.scrollTop = Math.max(0, top - height / 3);
  if (!state.settings.wrap) {
    const column = from - wsArea.value.lastIndexOf("\n", from - 1) - 1;
    const left = column * state.settings.fontSize * 0.6;
    if (
      left < wsArea.scrollLeft ||
      left > wsArea.scrollLeft + wsArea.clientWidth * 0.8
    )
      wsArea.scrollLeft = Math.max(0, left - wsArea.clientWidth / 3);
  }
  wsSyncLayers();
  wsDrawPosition();
}
function wsGoToLine(wanted) {
  if (!wsEditor.path) return;
  clearTimeout(wsEditor.timer);
  wsDraw();
  const lines = wsArea.value.split("\n");
  const line = Math.min(Math.max(1, Math.trunc(wanted) || 1), lines.length);
  const from = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
  if (!wsIsTouch()) wsArea.focus({ preventScroll: true });
  wsShowRange(from, from);
  // A caret is hard to spot, and is not drawn at all without the focus.
  const flash = $("#wsFlash");
  flash.style.top = `${wsTopOf(from) - wsArea.scrollTop}px`;
  flash.classList.remove("hidden");
  clearTimeout(wsGoToLine.timer);
  wsGoToLine.timer = setTimeout(() => flash.classList.add("hidden"), 1600);
}
async function wsAskLine() {
  const { path } = wsEditor;
  const total = wsArea.value.split("\n").length;
  const answer = await askText("Go to line", {
    hint: `1 to ${total}`,
    label: "Go",
  });
  if (answer === null || wsEditor.path !== path) return;
  if (!/^\d+$/.test(answer)) toast("Type a line number, like 12.");
  else wsGoToLine(Number(answer));
}

/* ---------- find in this file ---------- */
const wsFind = { open: false, exact: false, matches: [], index: -1, drawn: "" };
function wsFindOpen(open = true) {
  if (open && !wsEditor.path) return;
  wsFind.open = open;
  $("#wsFind").classList.toggle("hidden", !open);
  if (open) {
    const picked = currentSelection()?.text;
    const field = $("#wsFindText");
    if (picked && picked.length < 200 && !/[\r\n]/.test(picked))
      field.value = picked;
    field.focus();
    field.select();
  } else wsArea.focus({ preventScroll: true });
  wsFindRefresh();
}
/** Look again: the text, the words or the switch changed. */
function wsFindRefresh() {
  const query = wsFind.open && wsEditor.path ? $("#wsFindText").value : "";
  const { value } = wsArea;
  wsFind.matches = [];
  if (query) {
    const pattern = new RegExp(
      query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"),
      wsFind.exact ? "g" : "gi",
    );
    for (const match of value.matchAll(pattern)) {
      wsFind.matches.push([match.index, match.index + match[0].length]);
      if (wsFind.matches.length >= 2000) break;
    }
  }
  const { selectionStart, selectionEnd } = wsArea;
  wsFind.index = wsFind.matches.findIndex(
    ([from, to]) => from === selectionStart && to === selectionEnd,
  );
  wsDrawFind(query);
}
function wsDrawFind(query = $("#wsFindText").value) {
  const { matches, index } = wsFind;
  const total = matches.length >= 2000 ? "2000+" : matches.length;
  $("#wsFindCount").textContent = !query
    ? ""
    : !matches.length
      ? "None"
      : index < 0
        ? `${total} found`
        : `${index + 1} of ${total}`;
  const marks = $("#wsMarks");
  const show = matches.length > 0 && wsArea.value.length <= wsBigFile;
  marks.classList.toggle("hidden", !show);
  if (!show) {
    marks.replaceChildren();
    return;
  }
  const parts = [];
  let at = 0;
  matches.forEach(([from, to], i) => {
    parts.push(
      wsArea.value.slice(at, from),
      make("mark", {
        class: i === index ? "current" : "",
        text: wsArea.value.slice(from, to),
      }),
    );
    at = to;
  });
  marks.replaceChildren(...parts, `${wsArea.value.slice(at)}\n`);
}
function wsFindStep(step) {
  const { matches, index } = wsFind;
  if (!matches.length) return;
  const caret = wsArea.selectionStart;
  let next = index + step;
  if (index < 0) {
    next = matches.findIndex(([from]) => from >= caret);
    if (step < 0) next = (next < 0 ? matches.length : next) - 1;
    else if (next < 0) next = 0;
  }
  wsFind.index = (next + matches.length) % matches.length;
  wsShowRange(...matches[wsFind.index]);
  wsDrawFind();
}
function wsFindReplaceOne() {
  if (wsFind.index < 0) {
    wsFindStep(1);
    return;
  }
  const [from, to] = wsFind.matches[wsFind.index];
  const field = document.activeElement;
  wsReplaceRange(from, to, $("#wsFindReplace").value);
  wsFindRefresh();
  wsFindStep(1);
  if ($("#wsFind").contains(field)) field.focus();
}
function wsFindReplaceAll() {
  const { matches } = wsFind;
  if (!matches.length) return;
  const text = $("#wsFindReplace").value;
  const from = matches[0][0];
  const to = matches.at(-1)[1];
  let out = "";
  let at = from;
  for (const [start, end] of matches) {
    out += wsArea.value.slice(at, start) + text;
    at = end;
  }
  // One change, so one undo takes it back.
  wsReplaceRange(from, to, out);
  wsFindRefresh();
  toast(`Replaced ${wsMatches(matches.length)}.`);
}
on("#wsFindText", "input", () => {
  wsFindRefresh();
  // Show the first match from where the caret is, without taking the focus.
  if (wsFind.matches.length) {
    wsFind.index = -1;
    wsFindStep(1);
  }
});
on("#wsFind", "keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") wsFindOpen(false);
  else if (event.key !== "Enter" || event.target.tagName !== "INPUT") return;
  else if (event.target.id === "wsFindReplace") wsFindReplaceOne();
  else wsFindStep(event.shiftKey ? -1 : 1);
  event.preventDefault();
});
on("#wsFindNext", "click", () => wsFindStep(1));
on("#wsFindPrevious", "click", () => wsFindStep(-1));
on("#wsFindClose", "click", () => wsFindOpen(false));
on("#wsFindReplaceOne", "click", wsFindReplaceOne);
on("#wsFindReplaceAll", "click", wsFindReplaceAll);
on("#wsFindCase", "click", () => {
  wsFind.exact = !wsFind.exact;
  $("#wsFindCase").setAttribute("aria-pressed", String(wsFind.exact));
  wsFindRefresh();
});

/* ---------- keys ---------- */
wsArea.addEventListener("input", wsEditorChanged);
wsArea.addEventListener("scroll", () => {
  wsSyncLayers();
  wsKeepSpot();
  wsPlaceGhost();
});
wsArea.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  const command = event.metaKey || event.ctrlKey;
  const { key } = event;
  const free = wsEditor.tabFree;
  if (key !== "Shift") wsEditor.tabFree = false;
  if (command && !event.altKey && key.toLowerCase() === "f" && !event.shiftKey)
    wsFindOpen();
  else if (command && key === "Enter") wsAiEdit();
  else if (command || event.altKey) return;
  else if (key === "Tab") {
    if (free) return;
    if (!event.shiftKey && wsGhost.text) wsTakeGhost();
    else wsIndent(event.shiftKey);
  } else if (key === "Enter" && !event.shiftKey) wsNewLine();
  else if (key === "Escape") {
    if (wsGhost.text) wsDropGhost();
    else if (wsFind.open) wsFindOpen(false);
    else {
      wsEditor.tabFree = true;
      return;
    }
  } else return;
  event.preventDefault();
});
on(document, "selectionchange", () => {
  if (document.activeElement !== wsArea) return;
  wsDrawPosition();
  wsCheckGhost();
});
for (const type of ["keyup", "click"])
  wsArea.addEventListener(type, () => {
    wsDrawPosition();
    wsCheckGhost();
  });
wsArea.addEventListener("focus", () => wsRoot.classList.add("ws-typing"));
wsArea.addEventListener("blur", () => {
  wsRoot.classList.remove("ws-typing");
  wsEditor.tabFree = false;
  wsDropGhost();
});
if (typeof ResizeObserver === "function")
  new ResizeObserver(() => wsSyncLayers()).observe(wsArea);

$("#wsKeys").append(
  ..."Tab { } ( ) [ ] < > = / \" ' ;".split(" ").map((key) =>
    make("button", {
      type: "button",
      text: key,
      "data-insert": key,
      "aria-label": key === "Tab" ? "Indent" : `Insert ${key}`,
    }),
  ),
);
// A press must not take the focus, or the phone keyboard would close.
on("#wsKeys", "mousedown", (event) => event.preventDefault());
on("#wsKeys", "click", (event) => {
  const key = event.target.closest("button")?.dataset.insert;
  if (!key || !wsEditor.path) return;
  if (key !== "Tab")
    wsReplaceRange(wsArea.selectionStart, wsArea.selectionEnd, key);
  else if (wsGhost.text) wsTakeGhost();
  else wsIndent(false);
});

/* ---------- buttons ---------- */
async function wsAiEdit() {
  const { path } = wsEditor;
  if (!path) return;
  const selection = currentSelection();
  const instruction = await askText(
    selection ? `Edit the selected part of ${path}` : `Edit ${path}`,
    { hint: "What should change?", label: "Edit", rows: 3 },
  );
  if (instruction) editFileWithAI(path, instruction, { selection });
}
function wsSet(key, value) {
  state = { ...state, settings: { ...state.settings, [key]: value } };
  save();
  render("editor", "settings");
}
function wsMoreMenu() {
  const { wrap, syntax, fontSize } = state.settings;
  const { path } = wsEditor;
  const size = (next) => () => wsSet("fontSize", next);
  openSheet(
    [
      path && { label: "Find in this file", icon: "search", run: wsFindOpen },
      path && { label: "Go to line", icon: "chevron", run: wsAskLine },
      {
        label: "Search all files",
        icon: "search",
        run: () => {
          wsDrawer(true);
          $("#wsShowSearch").click();
        },
      },
      { label: "Run all tests", icon: "play", run: () => runAllTests() },
      {
        label: wrap ? "Do not wrap long lines" : "Wrap long lines",
        icon: "menu",
        run: () => wsSet("wrap", !wrap),
      },
      {
        label: syntax ? "Turn colours off" : "Turn colours on",
        icon: "eye",
        run: () => wsSet("syntax", !syntax),
      },
      fontSize < 28 && {
        label: "Larger text",
        icon: "plus",
        run: size(fontSize + 1),
      },
      fontSize > 10 && {
        label: "Smaller text",
        icon: "gear",
        run: size(fontSize - 1),
      },
    ]
      .filter(Boolean)
      .map((item) => ({ ...item, run: () => item.run() })),
    "Editor",
  );
}
on("#wsTabs", "click", (event) => {
  const { tab, close } = event.target.closest("button")?.dataset ?? {};
  if (tab !== undefined) openFile(tab);
  else if (close !== undefined) wsCloseTab(close);
});
on("#aiEditBtn", "click", () => wsAiEdit());
on("#wsRun", "click", () => runFile(wsEditor.path));
on("#previewBtn", "click", () => openPreview());
on("#wsMore", "click", () => wsMoreMenu());
on("#wsFileMore", "click", () => wsFileMenu(wsEditor.path));
on("#wsPosition", "click", () => wsAskLine());
on("#wsCheck", "click", async () => {
  const { path, text } = wsEditor;
  const found = await checkFile(path);
  if (wsEditor.path === path && wsEditor.text === text)
    $("#wsCheckResult").textContent = found;
});
when("view", (name) => {
  if (name !== "workspace") return;
  wsScrollToSpot();
  wsSyncLayers();
});
when("boot", () => {
  // Colours used to be off for everyone. Turn them on once; after that the
  // setting is the person's own.
  if (localGet("forgepilot-colours")) return;
  localSet("forgepilot-colours", "1");
  if (!state.settings.syntax) wsSet("syntax", true);
});
