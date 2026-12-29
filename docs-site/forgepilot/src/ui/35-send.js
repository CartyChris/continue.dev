/* ---------- send pipeline ---------- */
function extractContext(text) {
  const chips = [];
  const fileNames = Object.keys(state.files);
  const clean = text.replace(/@([\w./-]+)/g, (m, name) => {
    const hit = fileNames.find((f) => f === name || f.endsWith("/" + name) || f.split("/").pop() === name);
    if (hit) { chips.push(hit); return m; }
    const doc = state.docs.find((d) => d.url.includes(name));
    if (doc) { chips.push("docs:" + doc.url); return m; }
    if (name === "code") { chips.push(state.active); return m; }
    return m;
  });
  return { clean, chips };
}
function buildUserMessage(text, chips) {
  let extra = "";
  for (const c of chips) {
    if (c.startsWith("docs:")) {
      const d = state.docs.find((x) => "docs:" + x.url === c);
      if (d?.content) extra += `\n\n[Docs: ${d.url}]\n${d.content.slice(0, 6000)}`;
    } else if (state.files[c] != null) {
      extra += `\n\n[File: ${c}]\n\`\`\`\n${state.files[c].slice(0, 12000)}\n\`\`\``;
    }
  }
  if (state.mode !== "chat" && state.files[state.active] != null && !chips.includes(state.active))
    extra += `\n\n[Current file: ${state.active}]\n\`\`\`\n${state.files[state.active].slice(0, 12000)}\n\`\`\``;
  return text + extra;
}
async function send(rawText) {
  const { clean, chips } = extractContext(rawText);
  if (state.mode === "plan")
    addMsg("ai", "🗺️ PLAN MODE — read-only. I will inspect and propose, not modify.", { reasoning: true, open: false, ephemeral: true });
  if (state.mode === "agent") return agentLoop(clean, $("#chatProvider").value);
  if (state.mode === "edit") return runAiEdit(clean);
  const messages = [
    { role: "system", content: systemPrompt() },
    ...state.convo.slice(-12),
    { role: "user", content: buildUserMessage(clean, chips) },
  ];
  setBusy(true);
  const thinkEl = addThinking();
  try {
    const { text } = await callLLM(messages, {
      provider: $("#chatProvider").value,
      onToken: (t) => { thinkEl.innerHTML = renderMd(t); scrollMsgs(); },
    });
    thinkEl.remove();
    addMsg("ai", text || "(empty response)");
    buzz(12);
  } catch (e) {
    thinkEl.remove();
    if (e.name === "AbortError") { addMsg("ai", "⏹ Stopped.", { reasoning: true, ephemeral: true }); }
    else if (state.settings.fallback === "auto-fallback" && state.fallbackModel) {
      addMsg("ai", `⚠️ ${e.message} — retrying with fallback model…`, { reasoning: true, ephemeral: true });
      const t2 = addThinking();
      try {
        const { text } = await callLLM(messages, { model: state.fallbackModel, provider: $("#chatProvider").value });
        t2.remove();
        addMsg("ai", text || "(empty response)");
      } catch (e2) { t2.remove(); addMsg("ai", "⚠️ Fallback also failed: " + e2.message); }
    } else {
      addMsg("ai", "⚠️ Connector error: " + e.message);
    }
  } finally {
    setBusy(false);
  }
}
