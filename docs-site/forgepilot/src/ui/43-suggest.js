/* Workspace: suggestions while typing. A small, separate request that is
   thrown away as soon as the text, the caret, the file or the focus moves. */
const wsGhost = { timer: 0, controller: null, text: "", at: 0 };

function wsGhostPaid() {
  if (state.provider !== "openrouter") return false;
  const id = state.autocompleteModel;
  if (id === "openrouter/free" || id.endsWith(":free")) return false;
  const price = modelInfo(id)?.pricing;
  // Auto lists no price, but it sends requests to models that have one.
  if (id === "openrouter/auto" || !price) return true;
  return Number(price.prompt) > 0 || Number(price.completion) > 0;
}
function wsGhostOn() {
  const choice = localGet("forgepilot-autocomplete");
  return choice ? choice === "on" : !wsGhostPaid();
}
function wsDrawSuggestButton() {
  const button = $("#autocompleteBtn");
  const active = wsGhostOn();
  button.textContent = active ? "Suggestions on" : "Suggestions off";
  button.setAttribute("aria-pressed", String(active));
  button.title = wsGhostPaid()
    ? "The suggestion model costs money for every request."
    : "Suggest code while you type";
}
on("#autocompleteBtn", "click", () => {
  const active = !wsGhostOn();
  localSet("forgepilot-autocomplete", active ? "on" : "off");
  if (!active) wsDropGhost();
  wsDrawSuggestButton();
  toast(
    !active
      ? "Suggestions are off."
      : wsGhostPaid()
        ? `Suggestions are on. ${state.autocompleteModel} costs money each time you pause while typing.`
        : "Suggestions are on. They appear when you pause while typing.",
    { long: active },
  );
});

/** Forget the suggestion and the request for one. */
function wsDropGhost() {
  clearTimeout(wsGhost.timer);
  wsGhost.controller?.abort();
  wsGhost.controller = null;
  wsGhost.text = "";
  $("#autocompleteBox").classList.add("hidden");
}
/** The caret moved: a suggestion for another place is of no use. */
function wsCheckGhost() {
  if (!wsGhost.text && !wsGhost.controller) return;
  if (
    wsArea.selectionStart !== wsGhost.at ||
    wsArea.selectionEnd !== wsGhost.at
  )
    wsDropGhost();
}
function wsAskGhostSoon() {
  clearTimeout(wsGhost.timer);
  if (wsGhostOn()) wsGhost.timer = setTimeout(wsAskGhost, 700);
}
async function wsAskGhost() {
  const { path } = wsEditor;
  const { value, selectionStart: at, selectionEnd: end } = wsArea;
  if (!path || at !== end || document.activeElement !== wsArea) return;
  if (state.provider === "openrouter" && !sessionKey) return;
  if (!modelFor(state.provider, state.autocompleteModel) || overBudget())
    return;
  const before = value.slice(Math.max(0, at - 1500), at);
  const after = value.slice(at, at + 500);
  const line = before.split("\n").pop();
  if (before.trim().split("\n").length < 2) return;
  if (
    !/[({[=:,.]\s*$/.test(before) &&
    !/^\s*(function|const|let|var|class|return|import|if|for|while|async)\b[^;{}]*$/.test(
      line,
    )
  )
    return;
  const controller = new AbortController();
  wsGhost.controller = controller;
  wsGhost.at = at;
  const { sessionId } = state;
  let answer = null;
  try {
    answer = await callModel({
      messages: [
        {
          role: "system",
          content:
            "You complete code. Given the text before and after the cursor, reply with ONLY the text to insert at the cursor: no code fences, no explanation, at most 8 lines.",
        },
        {
          role: "user",
          content: `File: ${path}\nBEFORE CURSOR:\n${before}\n<|cursor|>\nAFTER CURSOR:\n${after}`,
        },
      ],
      provider: state.provider,
      model: state.autocompleteModel,
      signal: controller.signal,
      maxTokens: 160,
      record: false,
    });
  } catch (error) {
    // A missing suggestion is not worth a message, but it may have a cost.
    answer = { model: error.model, cost: error.cost };
  }
  // It has to be paid, also when nobody is waiting for it any more.
  if (answer?.cost) {
    panelLedgerCount(answer.model, answer.cost);
    agentUiAddCost(sessionId, answer.cost);
  }
  // Another request, a key press or a blur has taken over in the meantime.
  if (wsGhost.controller !== controller) return;
  wsGhost.controller = null;
  if (
    controller.signal.aborted ||
    document.activeElement !== wsArea ||
    wsEditor.path !== path ||
    wsArea.value !== value ||
    wsArea.selectionStart !== at ||
    wsArea.selectionEnd !== at
  )
    return;
  const clean = wsPlainText(answer?.text ?? "")
    .replace(/^\s*```[^\n]*\n/, "")
    .replace(/\n?```\s*$/, "")
    .trimEnd();
  if (!clean || clean.length > 600) return;
  wsGhost.text = clean;
  $("#autocompleteBox").replaceChildren(
    make("span", { class: "ws-ghost-text", text: clean }),
    make("span", {
      class: "hint",
      text: wsIsTouch() ? "Tap to accept" : "Tab to accept, Esc to dismiss",
    }),
  );
  $("#autocompleteBox").classList.remove("hidden");
  wsPlaceGhost();
}
/** Under the line with the caret, or at the bottom when there is no room. */
function wsPlaceGhost() {
  if (!wsGhost.text) return;
  const box = $("#autocompleteBox");
  const top = wsTopOf(wsGhost.at) - wsArea.scrollTop + wsLineHeight() + 4;
  const fits = top > 0 && top + box.offsetHeight < wsArea.clientHeight;
  box.style.top = fits ? `${top}px` : "auto";
  box.style.bottom = fits ? "auto" : "10px";
}
function wsTakeGhost() {
  const { text, at } = wsGhost;
  if (!text) return;
  wsDropGhost();
  wsReplaceRange(at, at, text);
  buzz(8);
}
on("#autocompleteBox", "mousedown", (event) => event.preventDefault());
on("#autocompleteBox", "click", () => wsTakeGhost());
