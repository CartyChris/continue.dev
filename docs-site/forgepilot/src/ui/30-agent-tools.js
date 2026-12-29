/* ---------- agent tools (Continue built-in tools parity) ---------- */
const agentTools = [
  { type: "function", function: { name: "read_file", description: "Read the full contents of a project file.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
  { type: "function", function: { name: "write_file", description: "Create or overwrite a project file with new content.", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
  { type: "function", function: { name: "list_files", description: "List all files in the project.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "search_files", description: "Case-insensitive substring search across all project files. Returns matching path:line entries.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "delete_file", description: "Delete a project file.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
];
function runTool(name, args) {
  switch (name) {
    case "read_file":
      return state.files[args.path] != null ? state.files[args.path].slice(0, 20000) : `Error: no such file '${args.path}'`;
    case "write_file": {
      if (!state.settings.writes) return "Error: file writes are disabled. Enable 'Allow file writes in Agent' in Settings.";
      pushUndo(args.path);
      state.files[args.path] = args.content;
      state.active = args.path;
      save(); render();
      return `Wrote ${args.path} (${args.content.length} chars).`;
    }
    case "list_files":
      return Object.keys(state.files).join("\n");
    case "search_files": {
      const q = String(args.query || "").toLowerCase();
      const hits = [];
      for (const [p, c] of Object.entries(state.files))
        c.split("\n").forEach((line, i) => {
          if (line.toLowerCase().includes(q)) hits.push(`${p}:${i + 1}: ${line.trim().slice(0, 140)}`);
        });
      return hits.slice(0, 30).join("\n") || "No matches.";
    }
    case "delete_file": {
      if (!state.settings.writes) return "Error: file writes are disabled in Settings.";
      if (state.files[args.path] == null) return `Error: no such file '${args.path}'`;
      pushUndo(args.path);
      delete state.files[args.path];
      if (!state.files[state.active]) state.active = Object.keys(state.files)[0] || "";
      save(); render();
      return `Deleted ${args.path}.`;
    }
    default:
      return `Error: unknown tool '${name}'`;
  }
}
async function agentLoop(userText, provider) {
  if (agentRunning) { toast("Agent already running"); return; }
  if (!state.settings.writes)
    addMsg("ai", "ℹ️ Agent note: file writes are currently disabled (Settings → 'Allow file writes in Agent'). I can read and search, but writes will be refused.", { reasoning: true, ephemeral: true });
  agentRunning = true;
  setBusy(true);
  const thinkEl = addThinking();
  const messages = [
    { role: "system", content: systemPrompt() },
    ...state.convo.slice(-12),
  ];
  try {
    for (let step = 0; step < 8; step++) {
      const { text, toolCalls } = await callLLM(messages, { provider, tools: agentTools });
      if (toolCalls && toolCalls.length) {
        messages.push({ role: "assistant", content: text || "", tool_calls: toolCalls });
        for (const tc of toolCalls) {
          const fn = tc.function?.name || "";
          let args = {};
          try { args = JSON.parse(tc.function?.arguments || "{}"); } catch (_) {}
          const summary = `${fn}(${Object.entries(args).map(([k, v]) => `${k}=${String(v).slice(0, 60)}`).join(", ")})`;
          if (state.settings.approval && !window.confirm(`Agent wants to run:\n\n${summary}\n\nAllow?`)) {
            messages.push({ role: "tool", tool_call_id: tc.id, content: "Denied by user." });
            addMsg("ai", `🚫 Tool denied: ${fn}`, { reasoning: true, ephemeral: true });
            continue;
          }
          addMsg("ai", `🔧 ${summary}`, { reasoning: true, ephemeral: true });
          buzz(15);
          const out = runTool(fn, args);
          messages.push({ role: "tool", tool_call_id: tc.id, content: String(out).slice(0, 12000) });
        }
        continue;
      }
      if (text) addMsg("ai", text);
      break;
    }
  } catch (e) {
    addMsg("ai", "⚠️ Agent error: " + e.message);
  } finally {
    thinkEl.remove();
    agentRunning = false;
    setBusy(false);
  }
}
