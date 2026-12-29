/* ----- composer ----- */
const promptTA = $("#prompt");
promptTA.addEventListener("input", updateSlashMenu);
promptTA.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendFromComposer(); }
  if (e.key === "Escape") hideSlash();
  if (e.key === "Tab" && !$("#slashMenu").classList.contains("hidden")) {
    e.preventDefault();
    $("#slashMenu button")?.click();
  }
});
function sendFromComposer() {
  const p = promptTA.value.trim();
  if (!p && !state.ctx.length) return;
  hideSlash();
  const chips = [...state.ctx];
  const withCtx = chips.map((c) => "@" + c).join(" ") + " " + p;
  state.ctx = [];
  renderCtxChips();
  addMsg("user", p || "(context attached)", { ctx: chips });
  promptTA.value = "";
  buzz(12);
  send(withCtx);
}
on("sendPrompt", "click", sendFromComposer);
on("stopBtn", "click", () => { abortCtl?.abort(); agentRunning = false; setBusy(false); addMsg("ai", "⏹ Stopped by user.", { reasoning: true, open: false, ephemeral: true }); });
on("ctxChips", "click", (e) => {
  const b = e.target.closest("[data-ctx]");
  if (!b) return;
  state.ctx.splice(Number(b.dataset.ctx), 1);
  save(); renderCtxChips();
});
on("sendMain", "click", () => {
  const p = $("#mainPrompt").value.trim();
  if (!p) return;
  addMsg("user", p);
  $("#mainPrompt").value = "";
  analyzeTask("");
  send(p);
});
on("mainPrompt", "input", (e) => analyzeTask(e.target.value));

/* ----- voice input (Web Speech API) ----- */
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null;
on("micBtn", "click", () => {
  if (!SpeechRec) { toast("Voice input not supported in this browser"); return; }
  if (recog) { try { recog.stop(); } catch (_) {} return; }
  recog = new SpeechRec();
  recog.lang = "en-US";
  recog.interimResults = true;
  const base = promptTA.value;
  recog.onresult = (e) => {
    const t = [...e.results].map((r) => r[0].transcript).join("");
    promptTA.value = (base ? base + " " : "") + t;
  };
  const done = () => { recog = null; $("#micBtn").textContent = "🎙️"; };
  recog.onend = done;
  recog.onerror = () => { done(); toast("Mic error — check permission"); };
  $("#micBtn").textContent = "🔴";
  buzz(15);
  try { recog.start(); } catch (_) { done(); }
});

/* ----- editor ----- */
const editor = $("#editor");
editor.addEventListener("input", () => {
  if (!state.files[state.active]) state.files[state.active] = "";
  state.files[state.active] = editor.value;
  save();
  syncHighlight();
  hideAutocomplete();
  scheduleAutocomplete();
});
editor.addEventListener("scroll", () => {
  const hl = $("#editorHl");
  hl.scrollTop = editor.scrollTop;
  hl.scrollLeft = editor.scrollLeft;
});
editor.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    if (acSuggestion) {
      editor.setRangeText(acSuggestion, editor.selectionStart, editor.selectionEnd, "end");
      state.files[state.active] = editor.value;
      save(); syncHighlight(); hideAutocomplete();
      buzz(8);
    } else {
      editor.setRangeText("  ", editor.selectionStart, editor.selectionEnd, "end");
      state.files[state.active] = editor.value;
      save(); syncHighlight();
    }
  }
  if (e.key === "Escape") hideAutocomplete();
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); runAiEdit(""); }
});
on("fileTree", "click", (e) => {
  const pin = e.target.closest("[data-pin]");
  if (pin) {
    e.stopPropagation();
    const p = pin.dataset.pin;
    state.pinned = state.pinned.includes(p) ? state.pinned.filter((x) => x !== p) : [...state.pinned, p];
    save(); render(); buzz(8);
    return;
  }
  const del = e.target.closest("[data-del]");
  if (del) {
    e.stopPropagation();
    const p = del.dataset.del;
    if (window.confirm(`Delete ${p}?`)) {
      pushUndo(p);
      delete state.files[p];
      if (state.active === p) state.active = Object.keys(state.files)[0] || "";
      save(); render();
      toast("Deleted " + p);
    }
    return;
  }
  const b = e.target.closest("[data-file]");
  if (b) { state.active = b.dataset.file; save(); render(); buzz(6); }
});
function newFile() {
  const n = window.prompt("File path", "src/new-module.js");
  if (!n) return;
  if (!state.files[n]) state.files[n] = "// New file\n";
  state.active = n;
  save(); render(); switchView("workspace");
}
on("newFile", "click", newFile);
on("newFile2", "click", newFile);
on("aiEditBtn", "click", () => {
  const instr = window.prompt(`AI Edit instruction for ${state.active}:`, "Improve this code: fix bugs, add validation and clarity.");
  if (instr !== null) { addMsg("user", `✏️ Edit ${state.active}: ${instr}`); runAiEdit(instr); }
});
on("previewBtn", "click", previewHtml);
on("syntaxBtn", "click", () => { state.settings.syntax = !state.settings.syntax; save(); render(); toast("Syntax highlighting " + (state.settings.syntax ? "on" : "off")); });
on("acceptDiff", "click", () => {
  const d = state.pendingDiff;
  if (!d) { toast("No pending diff"); return; }
  pushUndo(d.file);
  state.files[d.file] = d.proposed;
  state.pendingDiff = null;
  $("#diffBox").textContent = "Diff accepted ✓";
  save(); render();
  buzz(20);
  toast("Diff accepted");
  if (state.settings.autoTest) toast("Auto-lint: " + (/\bundefined\b|TODO/.test(d.proposed) ? "⚠️ found TODO/undefined" : "✓ no obvious issues"));
});
on("rejectDiff", "click", () => {
  state.pendingDiff = null;
  $("#diffBox").textContent = "Diff rejected.";
  toast("Diff rejected");
});
on("undoDiff", "click", () => {
  const prev = state.undoStack[state.active];
  if (prev === undefined || prev === null) { toast("Nothing to undo for this file"); return; }
  state.files[state.active] = prev;
  delete state.undoStack[state.active];
  save(); render();
  buzz(12);
  toast("Undo restored");
});
