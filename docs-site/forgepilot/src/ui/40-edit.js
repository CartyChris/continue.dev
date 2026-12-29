/* ---------- Continue-style inline Edit (real LLM diff) ---------- */
function pushUndo(path) {
  if (state.undoStack[path] === undefined) state.undoStack[path] = state.files[path] ?? null;
}
async function runAiEdit(instruction) {
  const file = state.active;
  const old = state.files[file] ?? "";
  const instr = instruction || "Improve this code: fix bugs, add validation and clarity.";
  if (!old.trim()) { toast("Current file is empty — nothing to edit"); return; }
  setBusy(true);
  const thinkEl = addThinking();
  const messages = [
    { role: "system", content: systemPrompt() },
    { role: "user", content: `${instr}\n\nFile: ${file}\n\`\`\`\n${old}\n\`\`\`` },
  ];
  try {
    const { text } = await callLLM(messages, {
      provider: $("#chatProvider").value,
      onToken: (t) => { thinkEl.innerHTML = renderMd(t); scrollMsgs(); },
    });
    thinkEl.remove();
    const m = text.match(/```[\w-]*\n([\s\S]*?)```/);
    const proposed = (m ? m[1] : text).replace(/\n$/, "");
    if (!proposed.trim()) throw new Error("Model returned an empty edit.");
    state.pendingDiff = { file, old, proposed };
    const oldLines = old.split("\n").slice(0, 40).map((l) => `<span class="del">- ${esc(l)}</span>`).join("\n");
    const newLines = proposed.split("\n").slice(0, 40).map((l) => `<span class="add">+ ${esc(l)}</span>`).join("\n");
    $("#diffBox").innerHTML = `${oldLines}\n${newLines}`;
    addMsg("ai", `📋 Proposed a rewrite of ${file} (${old.length} → ${proposed.length} chars). Review the diff in Workspace, then Accept or Reject.`);
    switchView("workspace");
    toast("Diff proposed");
  } catch (e) {
    thinkEl.remove();
    addMsg("ai", "⚠️ Edit failed: " + e.message);
  } finally {
    setBusy(false);
  }
}

/* ---------- autocomplete (Continue autocomplete parity, real) ---------- */
let acTimer = null;
let acSuggestion = "";
function scheduleAutocomplete() {
  clearTimeout(acTimer);
  acTimer = setTimeout(maybeAutocomplete, 900);
}
async function maybeAutocomplete() {
  const ed = $("#editor");
  if (document.activeElement !== ed) return;
  const pos = ed.selectionStart;
  const before = ed.value.slice(Math.max(0, pos - 800), pos);
  const after = ed.value.slice(pos, pos + 300);
  if (!before.trim() || before.trim().split("\n").length < 2) return;
  const lastLine = (before.split("\n").pop() || "");
  if (!/[({[=:,.]\s*$/.test(before) && !/^\s*(function|const|let|var|class|return|import|if|for|while|async)\b[^;{}]*$/.test(lastLine)) return;
  try {
    const { text } = await callLLM(
      [
        { role: "system", content: "You are a code autocomplete engine (like Continue autocomplete). Given code before and after the cursor, output ONLY the next few tokens/lines to insert at the cursor. No markdown fences, no explanation. Max 8 lines." },
        { role: "user", content: `BEFORE CURSOR:\n${before}\n<|cursor|>\nAFTER CURSOR:\n${after}` },
      ],
      { model: state.autocompleteModel, provider: state.provider, skipRecord: true }
    );
    const sug = text.replace(/```[\w-]*\n?/g, "").replace(/```/g, "").trimEnd();
    if (!sug || sug.length > 600) return;
    acSuggestion = sug;
    const box = $("#autocompleteBox");
    box.innerHTML = `<span class="hint">Tab to accept · Esc to dismiss</span>\n${esc(sug)}`;
    box.classList.remove("hidden");
  } catch (_) {}
}
function hideAutocomplete() {
  acSuggestion = "";
  $("#autocompleteBox").classList.add("hidden");
}
