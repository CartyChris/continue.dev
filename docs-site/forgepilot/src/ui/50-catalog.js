/* ---------- catalog ---------- */
async function loadCatalog() {
  const [, label, query] = filters.find((f) => f[0] === state.catalogFilter) || filters[0];
  $("#catalogState").textContent = "loading " + label + "…";
  let url = "https://openrouter.ai/api/v1/models";
  if (query) url += "?" + query;
  const r = await fetch(url);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const data = await r.json();
  state.models = data.data?.length ? data.data : fallbackModels;
  if (!state.models.some((m) => m.id === state.selectedModel)) state.selectedModel = state.models[0]?.id || state.selectedModel;
  $("#catalogState").textContent = `${state.models.length} live models`;
  save(); render();
}
async function detectLocal() {
  try {
    const base = state.ollamaUrl.replace(/\/v1\/.*$/, "").replace(/\/api\/.*$/, "").replace(/\/+$/, "");
    let models = [];
    try {
      const r = await fetch(base + "/api/tags");
      if (r.ok) {
        const d = await r.json();
        models = (d.models || []).map((m) => ({ id: m.name, name: "Ollama · " + m.name, context_length: 128000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature", "top_p", "top_k", "seed", "max_tokens"], input_modalities: ["text"], description: `Local Ollama model · ${((m.size || 0) / 1e9).toFixed(1)}GB` }));
      }
    } catch (_) {}
    if (!models.length) {
      const r = await fetch(base + "/v1/models");
      if (r.ok) {
        const d = await r.json();
        models = (d.data || []).map((m) => ({ id: m.id, name: "Local · " + m.id, context_length: m.context_length || 128000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature", "max_tokens"], input_modalities: ["text"], description: "Local OpenAI-compatible endpoint" }));
      }
    }
    if (!models.length) throw new Error("no local models found at " + base);
    const byId = new Map([...fallbackModels, ...state.models, ...models].map((m) => [m.id, m]));
    state.models = [...byId.values()];
    save(); render();
    toast(`Detected ${models.length} local model(s)`);
  } catch (e) {
    toast("Local detect failed: " + e.message);
  }
}
