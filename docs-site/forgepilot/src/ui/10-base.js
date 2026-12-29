/* =====================================================================
   ForgePilot Local v2.0 — Continue.dev parity, iOS-first
   ===================================================================== */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const storeKey = "forgepilot-local-v2";
const legacyKey = "local-ai-workbench-v1.2";
let sessionKey = "";
let abortCtl = null;
let agentRunning = false;

/* ---------- model data ---------- */
const fallbackModels = [
  { id: "openrouter/auto", name: "OpenRouter Auto", context_length: 200000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature", "top_p", "max_tokens", "tools"], input_modalities: ["text"], description: "Dynamic OpenRouter router — picks the best model per request." },
  { id: "openrouter/free", name: "OpenRouter Free", context_length: 128000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature", "tools"], input_modalities: ["text"], description: "Routes to available free models." },
  { id: "local/ollama", name: "Local model (Ollama)", context_length: 128000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["temperature", "top_p", "top_k", "seed", "max_tokens"], input_modalities: ["text"], description: "Whatever model your local runtime serves at the configured endpoint." },
];
const filters = [
  ["newest", "Newest", "sort=newest"],
  ["overall", "Best Overall", "sort=intelligence-high-to-low"],
  ["coding", "Best Coding", "sort=coding-high-to-low"],
  ["reasoning", "Reasoning", "supported_parameters=reasoning"],
  ["fastest", "Fastest", "sort=latency-low-to-high"],
  ["cheapest", "Cheapest", "sort=pricing-low-to-high"],
  ["context", "Largest Context", "sort=context-high-to-low"],
  ["multimodal", "Multimodal", "input_modalities=text,image"],
  ["tools", "Tool Calling", "supported_parameters=tools"],
  ["free", "Free", "max_price=0"],
];
