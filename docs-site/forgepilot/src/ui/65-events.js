/* =====================================================================
   EVENT WIRING
   ===================================================================== */
const on = (id, ev, fn) => { const el = $("#" + id); if (el) el.addEventListener(ev, fn); };

on("connectOpenRouter", "click", () => loadCatalog().catch((e) => toast("Catalog error: " + e.message)));
on("detectLocal", "click", detectLocal);
on("clearKey", "click", () => {
  sessionKey = "";
  localStorage.removeItem(storeKey + "-key");
  localStorage.removeItem(legacyKey + "-key");
  $("#openRouterKey").value = "";
  toast("API key forgotten");
});
on("modelFilters", "click", (e) => {
  const b = e.target.closest("[data-filter]");
  if (!b) return;
  state.catalogFilter = b.dataset.filter;
  save(); render();
  loadCatalog().catch(() => { $("#catalogState").textContent = "offline — showing cached"; });
});
on("modelSearch", "input", renderModels);
on("modelGrid", "click", (e) => {
  const b = e.target.closest("[data-model]");
  if (!b) return;
  state.selectedModel = b.dataset.model;
  save(); render();
  buzz(12);
  toast("Primary model: " + state.selectedModel);
});
on("openRouterKey", "input", (e) => {
  sessionKey = e.target.value;
  if (state.rememberKey) localStorage.setItem(storeKey + "-key", sessionKey);
});
on("rememberKey", "change", (e) => {
  state.rememberKey = e.target.checked;
  if (!state.rememberKey) localStorage.removeItem(storeKey + "-key");
  else if (sessionKey) localStorage.setItem(storeKey + "-key", sessionKey);
  save();
  toast(state.rememberKey ? "Key will be remembered on this device" : "Key is memory-only now");
});
on("ollamaUrl", "input", (e) => { state.ollamaUrl = e.target.value; save(); });
$$("input[name=provider]").forEach((r) =>
  r.addEventListener("change", (e) => { state.provider = e.target.value; save(); render(); buzz(8); })
);
$$("[data-mode]").forEach((b) =>
  b.addEventListener("click", () => { state.mode = b.dataset.mode; save(); render(); buzz(10); })
);
$$("[data-view]").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));

on("toggleAssistant", "click", () => showAssistant($("#assistantPanel").classList.contains("collapsed")));
on("closeAssistant", "click", () => showAssistant(false));
on("assistantFab", "click", () => { showAssistant(true); buzz(10); $("#prompt").focus(); });
