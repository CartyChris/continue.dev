/* ---------- state ---------- */
const seedFiles = {
  "src/app.js":
    'function hello(name) {\n  return `Welcome, ${name}!`;\n}\n\nconsole.log(hello("builder"));\n',
  "index.html":
    '<!doctype html>\n<html>\n  <head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>\n  <body>\n    <main id="app">Hello ForgePilot</main>\n  </body>\n</html>\n',
  "README.md": "# ForgePilot Local\n\nA browser-first, iOS-ready Continue.dev workbench.\n",
};
const seed = {
  active: "src/app.js",
  mode: "chat",
  provider: "ollama",
  selectedModel: "openrouter/auto",
  fallbackModel: "openrouter/free",
  autocompleteModel: "openrouter/free",
  judgeModel: "openrouter/auto",
  models: fallbackModels,
  catalogFilter: "newest",
  history: [],
  research: [],
  docs: [],
  rules: ["Prefer concise, production-ready code with brief explanations."],
  agents: [
    { name: "Default", prompt: "", model: "openrouter/auto" },
    { name: "iOS Swift Mentor", prompt: "You are an expert iOS/SwiftUI mentor. Answer with idiomatic Swift code and short explanations.", model: "openrouter/auto" },
  ],
  activeAgent: "Default",
  rememberKey: false,
  ollamaUrl: "http://127.0.0.1:11434/v1/chat/completions",
  settings: {
    temperature: 0.4, topP: 0.9, topK: 40, maxTokens: 2048, contextSize: 128000, seed: 0,
    reasoning: "medium", routing: "quality", fallback: "ask", approval: true, writes: false,
    autoTest: false, compact: false, animations: true, retention: "30 days",
    stream: true, haptics: true, syntax: false, theme: "dark",
  },
  files: { ...seedFiles },
  pinned: [],
  pendingDiff: null,
  undoStack: {},
  convo: [],
  ctx: [],
};
const mergeState = (base, over) => {
  const out = { ...base, ...(over || {}) };
  out.settings = { ...base.settings, ...((over || {}).settings || {}) };
  out.files = { ...base.files, ...((over || {}).files || {}) };
  for (const k of ["history", "research", "docs", "rules", "agents", "pinned", "convo", "ctx"])
    if (!Array.isArray(out[k])) out[k] = base[k].slice();
  if (!out.files[out.active]) out.active = Object.keys(out.files)[0] || "src/app.js";
  return out;
};
let state = mergeState(
  seed,
  JSON.parse(localStorage.getItem(storeKey) || localStorage.getItem(legacyKey) || "null") || {}
);
if (state.rememberKey) sessionKey = localStorage.getItem(storeKey + "-key") || localStorage.getItem(legacyKey + "-key") || "";

const save = () => {
  const copy = { ...state, pendingDiff: null };
  try { localStorage.setItem(storeKey, JSON.stringify(copy)); } catch (_) {}
  if (state.rememberKey && sessionKey) localStorage.setItem(storeKey + "-key", sessionKey);
};
const toast = (m) => {
  const t = $("#toast");
  t.textContent = m;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 2200);
};
/* ---------- haptics ---------- */
const buzz = (ms = 10) => {
  if (state?.settings?.haptics && navigator.vibrate) { try { navigator.vibrate(ms); } catch (_) {} }
};
const money = (v) => {
  const n = Number(v || 0);
  return n ? `$${(n * 1e6).toFixed(2)}/M` : "free/varies";
};
const caps = (m) => {
  const p = m.supported_parameters || [];
  const mods = m.input_modalities || m.architecture?.input_modalities || [];
  return [
    p.includes("reasoning") && "Reasoning",
    p.includes("tools") && "Tools",
    p.includes("response_format") && "Structured",
    mods.includes("image") && "Vision",
    (m.context_length || 0) >= 1e6 && "1M Context",
    (m.context_length || 0) >= 128000 && "Long Context",
    /code|coder|dev|program|agent|swift/i.test(`${m.name} ${m.id} ${m.description || ""}`) && "Coding",
  ].filter(Boolean);
};
