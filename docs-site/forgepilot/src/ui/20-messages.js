/* ---------- markdown-lite renderer (safe) ---------- */
const renderMd = (text) => {
  const parts = String(text).split(/```/);
  return parts
    .map((chunk, i) => {
      if (i % 2 === 1) {
        const nl = chunk.indexOf("\n");
        const code = nl === -1 ? chunk : chunk.slice(nl + 1);
        return `<pre><code>${esc(code)}</code></pre>`;
      }
      return esc(chunk)
        .replace(/`([^`\n]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    })
    .join("");
};

/* ---------- context pack (fixed null-crash from v1) ---------- */
function contextPack() {
  const files = Object.keys(state.files);
  const recent = files.slice(-4).join(", ") || "none";
  const cur = state.files[state.active] || "";
  const imports = (cur.match(/(?:import|from|require\()[^\n]+/g) || []).slice(0, 4).join(" | ") || "none";
  return `Current file: ${state.active}. Files: ${files.length}. Recent: ${recent}. Imports: ${imports}. Pinned: ${state.pinned.join(", ") || "none"}. Rules: ${state.rules.length}. Docs: ${state.docs.length}.`;
}

/* ---------- messages ---------- */
function scrollMsgs() {
  const m = $("#messages");
  m.scrollTop = m.scrollHeight;
}
function addMsg(role, text, opts = {}) {
  const el = document.createElement("div");
  el.className = `msg ${role}${opts.reasoning ? " reasoning" : ""}`;
  el.innerHTML = renderMd(text);
  if (opts.ctx && opts.ctx.length) {
    const c = document.createElement("div");
    c.className = "msg-ctx";
    c.innerHTML = opts.ctx.map((x) => `<span class="badge">@${esc(x)}</span>`).join("");
    el.prepend(c);
  }
  $("#messages").appendChild(el);
  if (opts.ephemeral !== true) {
    state.convo.push({ role: role === "user" ? "user" : "assistant", content: String(text).replace(/<[^>]+>/g, "") });
    if (state.convo.length > 60) state.convo = state.convo.slice(-60);
    save();
  }
  scrollMsgs();
  if (opts.open !== false) showAssistant(true);
  return el;
}
function addThinking() {
  const el = document.createElement("div");
  el.className = "msg ai";
  el.innerHTML = `<span class="thinking"><i></i><i></i><i></i></span>`;
  $("#messages").appendChild(el);
  scrollMsgs();
  showAssistant(true);
  return el;
}
function showAssistant(show = true) {
  $("#assistantPanel").classList.toggle("collapsed", !show);
  $("#toggleAssistant").textContent = show ? "Hide assistant" : "Show assistant";
}
