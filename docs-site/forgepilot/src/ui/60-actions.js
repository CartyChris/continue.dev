/* ---------- misc actions ---------- */
function clearChat() {
  state.convo = [];
  state.ctx = [];
  save();
  $("#messages").innerHTML = "";
  addMsg("ai", "Chat cleared. What are we building next? 🚀", { open: false, ephemeral: true });
  render();
}
function shareChat() {
  const text = state.convo.map((m) => `${m.role === "user" ? "🧑 You" : "🤖 Assistant"}:\n${m.content}`).join("\n\n---\n\n");
  if (!text.trim()) { toast("Nothing to share yet"); return; }
  shareOrDownload("forgepilot-chat.md", text, "text/markdown").then(() => toast("Chat shared/exported"));
}
function previewHtml() {
  const html = state.files["index.html"] ?? state.files[state.active] ?? "";
  if (!html.trim()) { toast("No HTML to preview"); return; }
  const w = window.open("", "_blank");
  if (!w) { toast("Popup blocked — allow popups"); return; }
  w.document.open();
  w.document.write(html);
  w.document.close();
  buzz(10);
}
function exportConfig() {
  const cfg = {
    name: "ForgePilot Local",
    version: "2.0",
    schema: "v1",
    models: (state.models || []).slice(0, 50).map((m) => ({ name: m.name || m.id, provider: state.provider, model: m.id })),
    rules: state.rules,
    agents: state.agents,
    docs: state.docs.map((d) => ({ url: d.url })),
    defaults: { model: state.selectedModel, fallback: state.fallbackModel, autocomplete: state.autocompleteModel },
  };
  download("forgepilot.config.json", JSON.stringify(cfg, null, 2));
  toast("Continue-style config exported");
}
async function importConfig(file) {
  try {
    const cfg = JSON.parse(await file.text());
    if (Array.isArray(cfg.rules)) state.rules = cfg.rules.map(String);
    if (Array.isArray(cfg.agents) && cfg.agents.length)
      state.agents = cfg.agents.map((a) => ({ name: String(a.name || "Agent"), prompt: String(a.prompt || ""), model: String(a.model || state.selectedModel) }));
    if (Array.isArray(cfg.docs)) state.docs = cfg.docs.map((d) => ({ url: String(typeof d === "string" ? d : d.url || ""), content: "", when: new Date().toLocaleString() })).filter((d) => d.url);
    if (cfg.defaults?.model) state.selectedModel = String(cfg.defaults.model);
    save(); render();
    toast("Config imported");
  } catch (e) {
    toast("Config import failed: " + e.message);
  }
}
async function addDocIndex() {
  const url = $("#docsUrl").value.trim();
  if (!/^https?:\/\//.test(url)) { toast("Enter a full https:// docs URL"); return; }
  buzz(10);
  let content = "";
  try {
    const r = await fetch(url);
    if (r.ok) {
      const html = await r.text();
      content = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 8000);
    }
  } catch (_) {}
  state.docs.unshift({ url, content, when: new Date().toLocaleString() });
  $("#docsUrl").value = "";
  save(); render();
  toast(content ? "Docs page indexed (" + content.length + " chars)" : "Indexed as reference (live fetch blocked by CORS)");
}
async function makeResearchBlock() {
  const topic = $("#researchPrompt").value.trim();
  if (!topic) { toast("Enter a research topic"); return; }
  $("#researchPrompt").value = "";
  buzz(10);
  try {
    const { text } = await callLLM(
      [
        { role: "system", content: "You are a research assistant. Produce a compact reasoning block: assumptions, evidence needed, risks, and the next concrete experiment." },
        { role: "user", content: topic },
      ],
      { provider: state.provider }
    );
    state.research.unshift({ title: topic.slice(0, 70), body: text });
  } catch (e) {
    state.research.unshift({ title: topic.slice(0, 70), body: `⚠️ LLM unavailable (${e.message}). Assumptions, evidence needed, risks and next experiment for: ${topic}` });
  }
  save(); render();
}

/* ---------- action sheet (iOS pattern) ---------- */
function openSheet(actions) {
  const inner = $("#actionSheetInner");
  inner.innerHTML =
    '<div class="sheet-grab"></div>' +
    actions.map((a, i) => `<button class="action secondary" data-act="${i}">${a.icon} ${a.label}</button>`).join("") +
    '<button class="action ghost" data-act="x">Cancel</button>';
  inner.querySelectorAll("[data-act]").forEach((b) => {
    b.onclick = () => {
      closeSheet();
      const a = actions[Number(b.dataset.act)];
      if (a) a.run();
    };
  });
  $("#actionSheet").classList.remove("hidden");
  buzz(10);
}
function closeSheet() { $("#actionSheet").classList.add("hidden"); }
