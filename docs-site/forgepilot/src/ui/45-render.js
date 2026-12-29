/* ---------- syntax highlight overlay ---------- */
function highlight(code) {
  const tok = [];
  let html = esc(code);
  // order: comments, strings, keywords, numbers, calls, tags
  html = html
    .replace(/(\/\*[\s\S]*?\*\/|\/\/[^\n]*|&lt;!--[\s\S]*?--&gt;)/g, (m) => { tok.push(`<span class="tok-c">${m}</span>`); return `\x00z${(tok.length - 1).toString(36)}z\x00`; })
    .replace(/(&quot;[^\n]*?&quot;|&#39;[^\n]*?&#39;|`[^`\n]*`)/g, (m) => { tok.push(`<span class="tok-s">${m}</span>`); return `\x00z${(tok.length - 1).toString(36)}z\x00`; })
    .replace(/\b(function|return|const|let|var|class|extends|import|from|export|default|if|else|for|while|do|switch|case|break|continue|new|try|catch|finally|throw|async|await|yield|typeof|instanceof|in|of|null|undefined|true|false|this|super|static|get|set|delete|void)\b/g, '<span class="tok-k">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-n">$1</span>')
    .replace(/([A-Za-z_$][\w$]*)(?=\s*\()/g, '<span class="tok-a">$1</span>')
    .replace(/(&lt;\/?[a-zA-Z][^&\s]*|\/?&gt;)/g, '<span class="tok-t">$1</span>')
    .replace(/\x00z([\da-z]+)z\x00/g, (m, i) => tok[parseInt(i, 36)]); // restore saved tokens
  return html + "\n";
}
function syncHighlight() {
  const on = state.settings.syntax;
  const hl = $("#editorHl");
  const ed = $("#editor");
  hl.classList.toggle("hidden", !on);
  ed.classList.toggle("transparent", on);
  if (on) {
    hl.innerHTML = highlight(ed.value);
    hl.scrollTop = ed.scrollTop;
    hl.scrollLeft = ed.scrollLeft;
  }
}

/* ---------- rendering ---------- */
function render() {
  const models = state.models?.length ? state.models : fallbackModels;
  $("#fileCount").textContent = Object.keys(state.files).length;
  $("#modelCount").textContent = models.length;
  $("#modeMetric").textContent = state.mode[0].toUpperCase() + state.mode.slice(1);
  $("#miniProvider").textContent = state.provider === "openrouter" ? "OpenRouter cloud" : "Ollama/local";
  $("#miniModel").textContent = state.selectedModel;
  $("#miniMode").textContent = state.mode[0].toUpperCase() + state.mode.slice(1);
  $("#openRouterKey").value = sessionKey;
  $("#rememberKey").checked = !!state.rememberKey;
  $("#ollamaUrl").value = state.ollamaUrl;
  $("#modelFilters").innerHTML = filters
    .map(([id, label]) => `<button class="chip ${state.catalogFilter === id ? "active" : ""}" data-filter="${id}">${label}</button>`)
    .join("");
  renderModels();
  renderSelects();
  $("#activePath").textContent = state.active;
  if ($("#editor").value !== (state.files[state.active] || "")) $("#editor").value = state.files[state.active] || "";
  syncHighlight();
  $("#fileTree").innerHTML =
    Object.keys(state.files)
      .sort((a, b) => (state.pinned.includes(b) ? 1 : 0) - (state.pinned.includes(a) ? 1 : 0) || a.localeCompare(b))
      .map(
        (p) => `<button class="file ${p === state.active ? "active" : ""}" data-file="${esc(p)}">
          <span class="fname">${state.pinned.includes(p) ? "📌 " : ""}${esc(p)}</span>
          <span class="fmeta"><span class="muted">${state.files[p].split("\n").length}l</span>
          <span class="icon-btn" data-pin="${esc(p)}" title="Pin">${state.pinned.includes(p) ? "📌" : "📍"}</span>
          <span class="icon-btn danger" data-del="${esc(p)}" title="Delete">✕</span></span>
        </button>`
      )
      .join("") || '<p class="muted">No files yet.</p>';
  $("#contextPack").textContent = contextPack();
  $("#historyList").innerHTML =
    state.history
      .map((h) => `<div class="cardlet"><strong>${esc(h.title)}</strong><p class="muted">${esc(h.meta)}</p><p class="muted">${esc(h.body)}</p></div>`)
      .join("") || '<p class="muted">No runs yet.</p>';
  $("#historyState").textContent = `${state.history.length} runs`;
  $("#researchCards").innerHTML =
    state.research.map((r) => `<div class="cardlet reasoning"><strong>${esc(r.title)}</strong><p>${renderMd(r.body)}</p></div>`).join("") ||
    '<p class="muted">No reasoning blocks yet.</p>';
  $("#docsList").innerHTML =
    state.docs
      .map(
        (d, i) => `<div class="cardlet"><strong>${esc(d.url)}</strong><p class="muted">${d.content ? d.content.length + " chars indexed" : "reference only (CORS)"} · ${esc(d.when)}</p>
          <button class="ghost" data-rm-doc="${i}">Remove</button></div>`
      )
      .join("") || '<p class="muted">No docs indexed yet.</p>';
  $("#docsState").textContent = `${state.docs.length} indexed`;
  $("#rulesList").innerHTML =
    state.rules.map((r, i) => `<div class="cardlet"><p style="margin:0 0 6px">${esc(r)}</p><button class="ghost" data-rm-rule="${i}">Remove</button></div>`).join("") ||
    '<p class="muted">No rules yet.</p>';
  $("#agentsList").innerHTML =
    state.agents
      .map(
        (a, i) => `<div class="cardlet ${a.name === state.activeAgent ? "reasoning" : ""}">
          <strong>${a.name === state.activeAgent ? "✅ " : ""}${esc(a.name)}</strong>
          <p class="muted">${esc(a.model)} · ${esc((a.prompt || "default assistant").slice(0, 90))}</p>
          <div class="row"><button class="secondary" data-use-agent="${i}">Use</button>
          ${i > 0 ? `<button class="ghost danger" data-rm-agent="${i}">Delete</button>` : ""}</div></div>`
      )
      .join("");
  $("#agentsState").textContent = `${state.agents.length} agents · active: ${state.activeAgent}`;
  $("#assistantSub").textContent = `${state.activeAgent} · ${state.mode} · ${state.provider}`;
  $$("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.mode));
  $$("input[name=provider]").forEach((r) => {
    r.checked = r.value === state.provider;
    r.closest(".chip")?.classList.toggle("active", r.checked);
  });
  const s = state.settings;
  $("#temperature").value = s.temperature; $("#topP").value = s.topP; $("#topK").value = s.topK;
  $("#maxTokens").value = s.maxTokens; $("#contextSize").value = s.contextSize; $("#seedValue").value = s.seed;
  $("#reasoningLevel").value = s.reasoning; $("#routingPref").value = s.routing;
  $("#fallbackBehavior").value = s.fallback; $("#retention").value = s.retention; $("#themePref").value = s.theme;
  $("#streamResponses").checked = s.stream; $("#agentApproval").checked = s.approval;
  $("#allowWrites").checked = s.writes; $("#hapticsToggle").checked = s.haptics;
  $("#syntaxHl").checked = s.syntax; $("#autoTest").checked = s.autoTest;
  $("#compactMode").checked = s.compact; $("#animations").checked = s.animations;
  document.body.style.fontSize = s.compact ? "14px" : "";
  document.body.dataset.theme = s.theme;
  document.body.classList.toggle("no-anim", !s.animations);
  renderCtxChips();
  analyzeTask($("#mainPrompt")?.value || "");
}
function renderModels() {
  const q = ($("#modelSearch")?.value || "").toLowerCase();
  const models = (state.models || fallbackModels).filter((m) =>
    `${m.id} ${m.name || ""} ${m.description || ""}`.toLowerCase().includes(q)
  );
  $("#modelGrid").innerHTML =
    models
      .slice(0, 80)
      .map(
        (m) => `<button class="model-card ${m.id === state.selectedModel ? "selected" : ""}" data-model="${esc(m.id)}">
          <strong>${esc(m.name || m.id)}</strong><span class="muted">${esc(m.id)}</span>
          <div>${caps(m).map((c) => `<span class="cap">✓ ${c}</span>`).join("") || '<span class="cap">metadata</span>'}</div>
          <span class="muted">${((m.context_length || 0) / 1000).toFixed(0)}k context · ${esc((m.supported_parameters || []).slice(0, 5).join(", ") || "provider defaults")}</span>
          <span class="price">${money(m.pricing?.prompt)} in · ${money(m.pricing?.completion)} out</span>
        </button>`
      )
      .join("") || '<p class="muted">No models match. Load the live catalog or adjust filters.</p>';
}
function renderSelects() {
  const models = state.models || fallbackModels;
  const opts = models.map((m) => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`).join("");
  ["primaryModel", "fallbackModel", "autocompleteModel", "judgeModel", "arenaA", "arenaB", "arenaC", "agentModel"].forEach((id) => {
    const el = $("#" + id);
    if (el) el.innerHTML = opts;
  });
  const pick = (id, v) => {
    const el = $("#" + id);
    if (!el) return;
    el.value = models.some((m) => m.id === v) ? v : models[0]?.id;
  };
  pick("primaryModel", state.selectedModel);
  pick("fallbackModel", state.fallbackModel);
  pick("autocompleteModel", state.autocompleteModel);
  pick("judgeModel", state.judgeModel);
  pick("arenaA", state.selectedModel);
  pick("arenaB", state.fallbackModel);
  pick("arenaC", state.autocompleteModel);
  pick("agentModel", state.selectedModel);
}
function renderCtxChips() {
  $("#ctxChips").innerHTML = state.ctx
    .map((c, i) => `<span class="badge" data-ctx="${i}">@${esc(c)} ✕</span>`)
    .join("");
}

const views = ["chat", "models", "workspace", "arena", "docs", "agents", "history", "settings"];
let currentView = "chat";
function switchView(v) {
  if (!views.includes(v)) return;
  currentView = v;
  buzz(8);
  $$("[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  views.forEach((id) => $("#" + id + "View")?.classList.toggle("hidden", id !== v));
  $("#viewTitle").textContent = {
    chat: "Chat Workbench", models: "Latest Models", workspace: "AI Coding Workbench",
    arena: "Multi-model Arena", docs: "Docs + Rules", agents: "Custom Agents",
    history: "History + Research", settings: "Power Settings",
  }[v];
}

/* ---------- AUTO router analysis ---------- */
function analyzeTask(text) {
  const s = (text || "").toLowerCase();
  const coding = /code|refactor|bug|html|css|js|ts|swift|component|function|fix|error/.test(s) ? 10 : 4;
  const reason = /why|plan|architecture|reason|research|compare|design/.test(s) ? 9 : 5;
  const context = /project|files|repo|component|import|@/.test(s) ? 9 : 4;
  const speed = /quick|fast|autocomplete|cheap|short/.test(s) ? 9 : 5;
  $("#autoBars").innerHTML = [["Coding", coding], ["Reasoning", reason], ["Context", context], ["Speed", speed]]
    .map(([n, v]) => `<small>${n}</small><span style="width:${v * 10}%"></span>`)
    .join("");
  const models = state.models || fallbackModels;
  const rec =
    (context > 6 && models.find((m) => caps(m).includes("Long Context") && caps(m).includes("Coding"))) ||
    models.find((m) => caps(m).includes("Coding")) ||
    models[0];
  $("#autoAnalysis").textContent = `Recommended: ${rec?.name || rec?.id || "openrouter/auto"} · scores C${coding}/R${reason}/X${context}/S${speed}. Fallback: ${state.fallbackModel}.`;
}
