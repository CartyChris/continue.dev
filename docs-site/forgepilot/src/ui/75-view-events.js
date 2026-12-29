/* ----- arena (fixed escaping + real judge) ----- */
on("runArena", "click", async () => {
  const promptText = $("#arenaPrompt").value.trim() || "Compare approaches for building a local-first iOS-friendly HTML game app.";
  const ids = [...new Set([$("#arenaA").value, $("#arenaB").value, $("#arenaC").value].filter(Boolean))];
  $("#arenaState").textContent = "running…";
  $("#arenaResults").innerHTML = ids.map((id) => `<div class="arena-card"><strong>${esc(id)}</strong><p class="muted">running…</p></div>`).join("");
  const results = await Promise.all(
    ids.map(async (id) => {
      const t = performance.now();
      try {
        const { text } = await callLLM(
          [
            { role: "system", content: "You are competing in a model arena. Give your best, most complete answer. Be concise." },
            { role: "user", content: promptText },
          ],
          { model: id, provider: $("#chatProvider").value }
        );
        return { id, text, sec: ((performance.now() - t) / 1000).toFixed(1) };
      } catch (e) {
        return { id, text: "Error: " + e.message, sec: "0" };
      }
    })
  );
  $("#arenaResults").innerHTML = results
    .map((r) => `<div class="arena-card"><strong>${esc(r.id)}</strong><p>${renderMd(r.text)}</p><p class="muted">${r.sec}s · measured client-side</p></div>`)
    .join("");
  $("#arenaState").textContent = "complete";
  $("#arenaResults").dataset.last = JSON.stringify({ promptText, results });
  buzz(20);
});
on("judgeArena", "click", async () => {
  const last = $("#arenaResults").dataset.last;
  if (!last) { toast("Run the arena first"); return; }
  const { promptText, results } = JSON.parse(last);
  $("#arenaState").textContent = "judging…";
  try {
    const { text } = await callLLM(
      [
        { role: "system", content: "You are a strict judge. Criteria: correctness, reasoning, code quality, completeness, hallucination risk, instruction following. Rank the answers, explain briefly, then declare a winner." },
        { role: "user", content: `PROMPT:\n${promptText}\n\n${results.map((r, i) => `ANSWER ${String.fromCharCode(65 + i)} (${r.id}):\n${r.text}`).join("\n\n")}` },
      ],
      { model: state.judgeModel, provider: $("#chatProvider").value }
    );
    addMsg("ai", "🏆 **Judge verdict**\n\n" + text);
    $("#arenaState").textContent = "judged";
  } catch (e) {
    $("#arenaState").textContent = "judge failed";
    toast("Judge error: " + e.message);
  }
});

/* ----- docs / rules / agents ----- */
on("addDoc", "click", addDocIndex);
on("docsList", "click", (e) => {
  const b = e.target.closest("[data-rm-doc]");
  if (!b) return;
  state.docs.splice(Number(b.dataset.rmDoc), 1);
  save(); render();
});
on("addRule", "click", () => {
  const v = $("#newRule").value.trim();
  if (!v) return;
  state.rules.push(v);
  $("#newRule").value = "";
  save(); render(); buzz(8);
});
on("rulesList", "click", (e) => {
  const b = e.target.closest("[data-rm-rule]");
  if (!b) return;
  state.rules.splice(Number(b.dataset.rmRule), 1);
  save(); render();
});
on("createAgent", "click", () => {
  const name = $("#agentName").value.trim();
  const promptText = $("#agentPrompt").value.trim();
  if (!name) { toast("Give the agent a name"); return; }
  state.agents.push({ name, prompt: promptText, model: $("#agentModel").value || state.selectedModel });
  state.activeAgent = name;
  $("#agentName").value = "";
  $("#agentPrompt").value = "";
  save(); render(); buzz(15);
  toast("Agent created and activated");
});
on("agentsList", "click", (e) => {
  const use = e.target.closest("[data-use-agent]");
  if (use) {
    state.activeAgent = state.agents[Number(use.dataset.useAgent)].name;
    save(); render(); buzz(10);
    toast("Active agent: " + state.activeAgent);
    return;
  }
  const rm = e.target.closest("[data-rm-agent]");
  if (rm) {
    const a = state.agents[Number(rm.dataset.rmAgent)];
    if (state.activeAgent === a.name) state.activeAgent = "Default";
    state.agents.splice(Number(rm.dataset.rmAgent), 1);
    save(); render();
  }
});
on("exportConfig", "click", exportConfig);
on("importConfig", "click", () => $("#importConfigFile").click());
on("importConfigFile", "change", (e) => { if (e.target.files[0]) importConfig(e.target.files[0]); e.target.value = ""; });
on("configBtn", "click", () => { switchView("agents"); setTimeout(() => $("#exportConfig").focus(), 120); });

/* ----- research ----- */
on("makeResearch", "click", makeResearchBlock);

/* ----- settings ----- */
["primaryModel", "fallbackModel", "autocompleteModel", "judgeModel"].forEach((id) =>
  on(id, "change", (e) => {
    const map = { primaryModel: "selectedModel", fallbackModel: "fallbackModel", autocompleteModel: "autocompleteModel", judgeModel: "judgeModel" };
    state[map[id]] = e.target.value;
    save(); render();
  })
);
["temperature", "topP", "topK", "maxTokens", "contextSize", "seedValue"].forEach((id) =>
  on(id, "input", (e) => {
    const key = id === "seedValue" ? "seed" : id;
    state.settings[key] = Number(e.target.value);
    save();
  })
);
{
  const map = { reasoningLevel: "reasoning", routingPref: "routing", fallbackBehavior: "fallback", retention: "retention", themePref: "theme" };
  Object.keys(map).forEach((id) =>
    on(id, "change", (e) => { state.settings[map[id]] = e.target.value; save(); render(); })
  );
}
{
  const map = { streamResponses: "stream", agentApproval: "approval", allowWrites: "writes", hapticsToggle: "haptics", syntaxHl: "syntax", autoTest: "autoTest", compactMode: "compact", animations: "animations" };
  Object.keys(map).forEach((id) =>
    on(id, "change", (e) => { state.settings[map[id]] = e.target.checked; save(); render(); })
  );
}

/* ----- export / import / share ----- */
on("exportBtn", "click", () => {
  const exported = { ...state, rememberKey: false, pendingDiff: null };
  shareOrDownload("forgepilot-workspace.json", JSON.stringify(exported, null, 2)).then(() => toast("Exported (API key never included)"));
});
on("importBtn", "click", () => $("#importFile").click());
on("importFile", "change", async (e) => {
  const f = e.target.files[0];
  if (f) {
    try {
      state = mergeState(seed, JSON.parse(await f.text()));
      save(); render();
      toast("Imported");
    } catch (err) {
      toast("Import failed: " + err.message);
    }
  }
  e.target.value = "";
});
