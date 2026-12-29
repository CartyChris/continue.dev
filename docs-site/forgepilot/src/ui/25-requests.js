/* ---------- system prompt: modes + agents + rules (Continue parity) ---------- */
function systemPrompt() {
  const agent = state.agents.find((a) => a.name === state.activeAgent) || state.agents[0];
  const modeLine = {
    chat: "You are in Chat mode: answer questions and discuss code. Do not modify files.",
    plan: "You are in Plan mode: READ-ONLY. Inspect, search and propose a step-by-step implementation plan. Never output code edits.",
    edit: "You are in Edit mode: output the FULL rewritten file content only, wrapped in a single ``` code block. No prose before or after.",
    agent: "You are in Agent mode: use the provided tools to read, write, search and manage the project. Prefer small, verified steps. Ask before destructive actions.",
  }[state.mode];
  const rules = state.rules.length ? `\nProject rules:\n${state.rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}` : "";
  const docs = state.docs.length ? `\nAvailable @Docs indexes: ${state.docs.map((d) => d.url).join(", ")}` : "";
  return `${agent?.prompt ? agent.prompt + "\n" : ""}You are ForgePilot, a Continue.dev-style coding workbench assistant. ${modeLine}\n${contextPack()}${rules}${docs}`;
}

/* ---------- request building (catalog-aware: fixes v1 POST-body bug) ---------- */
function requestPayload(messages, model = state.selectedModel, opts = {}) {
  const body = {
    model,
    messages,
    stream: !!opts.stream,
    max_tokens: Number(state.settings.maxTokens) || 2048,
  };
  const m = (state.models || []).find((x) => x.id === model);
  const known = m ? new Set(m.supported_parameters || []) : null;
  const allow = (p) => !known || known.has(p) || ["temperature", "top_p", "max_tokens"].includes(p);
  if (allow("temperature")) body.temperature = Number(state.settings.temperature);
  if (allow("top_p")) body.top_p = Number(state.settings.topP);
  if (allow("top_k")) body.top_k = Number(state.settings.topK);
  if (allow("seed") && Number(state.settings.seed)) body.seed = Number(state.settings.seed);
  if (allow("reasoning") && state.settings.reasoning !== "off") body.reasoning = { effort: state.settings.reasoning };
  if (opts.tools) { body.tools = opts.tools; body.tool_choice = "auto"; }
  return body;
}
function providerInfo(override) {
  const p = override && override !== "auto" ? override : state.provider;
  if (p === "openrouter") {
    if (!sessionKey) throw new Error("OpenRouter key is empty. Paste it in Models view or switch to Ollama.");
    return {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + sessionKey,
        "HTTP-Referer": location.href,
        "X-Title": "ForgePilot Local",
      },
    };
  }
  return { url: state.ollamaUrl, headers: { "Content-Type": "application/json" } };
}
function setBusy(b) {
  $("#statusDot").classList.toggle("busy", b);
  $("#readyState").textContent = b ? "working…" : "ready";
  $("#stopBtn").classList.toggle("hidden", !b);
  $("#sendPrompt").classList.toggle("hidden", b);
}

/* ---------- streaming / non-streaming call ---------- */
async function callLLM(messages, { model, provider, tools, onToken, skipRecord } = {}) {
  const useStream = state.settings.stream && !tools;
  const info = providerInfo(provider);
  const started = performance.now();
  const body = requestPayload(messages, model || state.selectedModel, { stream: useStream, tools });
  abortCtl = new AbortController();
  const r = await fetch(info.url, { method: "POST", headers: info.headers, body: JSON.stringify(body), signal: abortCtl.signal });
  if (!r.ok) {
    const errText = await r.text();
    throw new Error((errText || "HTTP " + r.status).slice(0, 400));
  }
  let text = "";
  let usage = null;
  let toolCalls = null;
  if (useStream && r.body) {
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith("data:")) continue;
        const payload = s.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const j = JSON.parse(payload);
          const delta = j.choices?.[0]?.delta?.content ?? j.choices?.[0]?.message?.content ?? "";
          if (delta) { text += delta; onToken && onToken(text); }
          if (j.usage) usage = j.usage;
        } catch (_) {}
      }
    }
  } else {
    const data = await r.json();
    const msg = data.choices?.[0]?.message;
    text = msg?.content ?? "";
    toolCalls = msg?.tool_calls || null;
    usage = data.usage || null;
    if (data.usage?.cost != null) usage = { ...usage, cost: data.usage.cost };
  }
  if (!skipRecord) recordRun(model || state.selectedModel, started, usage);
  return { text, toolCalls };
}

function recordRun(model, started, usage) {
  const sec = ((performance.now() - started) / 1000).toFixed(1);
  const cost = Number(usage?.cost || 0);
  state.history.unshift({
    title: model,
    meta: `${sec}s · in ${usage?.prompt_tokens ?? "?"} · out ${usage?.completion_tokens ?? "?"} · \$${cost.toFixed(5)}`,
    body: new Date().toLocaleString(),
    cost,
  });
  if (state.history.length > 100) state.history.length = 100;
  const total = state.history.reduce((a, h) => a + (h.cost || 0), 0);
  $("#costMetric").textContent = "$" + total.toFixed(3);
  $("#historyState").textContent = `${state.history.length} runs`;
  save();
}
