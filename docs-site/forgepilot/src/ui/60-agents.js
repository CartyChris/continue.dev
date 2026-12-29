/* ---------- agents ---------- */
const panelSameName = (a, b) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();
/** `name`, or "name 2", "name 3"... when it is taken. */
function panelFreeName(name, taken, join = " ") {
  let free = name;
  for (let n = 2; taken.some((t) => panelSameName(t, free)); n += 1)
    free = `${name}${join}${n}`;
  return free;
}
/** Older versions let two agents share a name, and only the first was used. */
function panelUniqueAgents() {
  const names = [];
  for (const { name } of state.agents) names.push(panelFreeName(name, names));
  if (names.every((name, i) => name === state.agents[i].name)) return;
  state = {
    ...state,
    agents: state.agents.map((agent, i) => ({ ...agent, name: names[i] })),
  };
  save();
}
when("boot", () => {
  panelUniqueAgents();
  render("agents");
});

let panelAgentEdit = null; // the name of the agent in the form, null for a new one
function panelAgentForm(agent) {
  panelAgentEdit = agent?.name ?? null;
  $("#agentName").value = agent?.name ?? "";
  $("#agentPrompt").value = agent?.prompt ?? "";
  $("#agentFormTitle").textContent = agent ? "Edit agent" : "New agent";
  $("#createAgent").textContent = agent ? "Save changes" : "Create agent";
  $("#cancelAgent").classList.toggle("hidden", !agent);
  fillModelSelect("#agentModel", agent?.model, { empty: "Same as main model" });
  panelStatus("#agentStatus", "");
  if (!agent) return;
  $("#agentForm").scrollIntoView({ block: "nearest" });
  $("#agentName").focus();
}
/** Make an agent the active one, and its own model the one in use. */
function panelAgentUse(name) {
  const agent = state.agents.find((a) => a.name === name);
  if (!agent) return;
  state = { ...state, activeAgent: name };
  if (agent.model.startsWith("local/"))
    state = {
      ...state,
      provider: "ollama",
      localModel: agent.model.slice(6),
    };
  else if (agent.model) state = { ...state, provider: "openrouter" };
  save();
  render();
  buzz();
  toast(
    `"${name}" is in use${agent.model ? ` with ${panelModelName(agent.model)}` : ""}.`,
  );
}
on("#createAgent", "click", () => {
  const name = $("#agentName").value.trim();
  if (!name) {
    panelStatus("#agentStatus", "Give the agent a name.", true);
    $("#agentName").focus();
    return;
  }
  const old = panelAgentEdit;
  const others = state.agents.filter((a) => a.name !== old);
  if (others.some((a) => panelSameName(a.name, name))) {
    panelStatus("#agentStatus", "Another agent has this name.", true);
    return;
  }
  const agent = {
    name,
    prompt: $("#agentPrompt").value.trim(),
    model: $("#agentModel").value,
  };
  const known = state.agents.some((a) => a.name === old);
  state = {
    ...state,
    agents: known
      ? state.agents.map((a) => (a.name === old ? agent : a))
      : [...state.agents, agent],
    activeAgent: known && state.activeAgent === old ? name : state.activeAgent,
  };
  panelAgentForm(null);
  // A new agent is made to be used; an active one may have a new model.
  if (!known || state.activeAgent === name) panelAgentUse(name);
  else {
    save();
    render();
    toast("Agent saved.");
  }
});
on("#cancelAgent", "click", () => panelAgentForm(null));
function panelAgentRemove(agent) {
  const wasActive = state.activeAgent === agent.name;
  if (panelAgentEdit === agent.name) panelAgentForm(null);
  const index = state.agents.indexOf(agent);
  if (index < 0 || state.agents.length < 2) return;
  const agents = state.agents.filter((a) => a !== agent);
  state = {
    ...state,
    agents,
    activeAgent: wasActive ? agents[0].name : state.activeAgent,
  };
  save();
  render();
  toast("Agent deleted.", {
    action: "Undo",
    run: () => {
      const back = {
        ...agent,
        name: panelFreeName(
          agent.name,
          state.agents.map((a) => a.name),
        ),
      };
      state = {
        ...state,
        agents: state.agents.toSpliced(index, 0, back),
        activeAgent: wasActive ? back.name : state.activeAgent,
      };
      save();
      render();
    },
  });
}
function panelAgentCard(agent) {
  const active = agent.name === state.activeAgent;
  const { name } = agent;
  const duplicate = () => {
    const names = state.agents.map((a) => a.name);
    const copy = { ...agent, name: panelFreeName(`${name} copy`, names) };
    state = { ...state, agents: [...state.agents, copy] };
    save();
    render("agents");
    toast(`Made "${copy.name}".`);
  };
  return make(
    "div",
    { class: "cardlet" },
    make(
      "div",
      { class: "panel-line" },
      make("strong", { text: name }),
      active && make("span", { class: "pill", text: "In use" }),
    ),
    panelNote(agent.model ? panelModelName(agent.model) : "Same as main model"),
    agent.prompt && panelNote(agent.prompt.slice(0, 160)),
    make(
      "div",
      { class: "row" },
      !active &&
        panelButton("Use", () => panelAgentUse(name), {
          "aria-label": `Use ${name}`,
        }),
      panelIconButton("edit", `Edit ${name}`, () => panelAgentForm(agent), {
        "data-focus": `edit ${name}`,
      }),
      panelIconButton("copy", `Duplicate ${name}`, duplicate, {
        "data-focus": `copy ${name}`,
      }),
      state.agents.length > 1 &&
        panelIconButton("trash", `Delete ${name}`, () =>
          panelAgentRemove(agent),
        ),
    ),
  );
}

/* ---------- saved prompts ---------- */
const panelPromptTaken = new Set(
  "plan agent edit test review explain fix docs share new help".split(" "),
);
/** A name that works after "/" in the message box. */
const panelPromptName = (text) =>
  text
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
let panelPromptEdit = null;
function panelPromptForm(prompt) {
  panelPromptEdit = prompt?.name ?? null;
  $("#promptName").value = prompt?.name ?? "";
  $("#promptDescription").value = prompt?.description ?? "";
  $("#promptText").value = prompt?.prompt ?? "";
  $("#promptFormTitle").textContent = prompt ? "Edit prompt" : "New prompt";
  $("#cancelPrompt").classList.toggle("hidden", !prompt);
  panelStatus("#promptStatus", "");
  if (!prompt) return;
  $("#promptForm").scrollIntoView({ block: "nearest" });
  $("#promptName").focus();
}
on("#savePrompt", "click", () => {
  const name = panelPromptName($("#promptName").value);
  const text = $("#promptText").value.trim();
  const old = panelPromptEdit;
  const taken = state.prompts.some(
    (p) => p.name !== old && panelSameName(p.name, name),
  );
  const problem =
    !name || !text
      ? "A prompt needs a name and a text."
      : panelPromptTaken.has(name)
        ? `/${name} already does something else. Pick another name.`
        : taken && "Another prompt has this name.";
  if (problem) {
    panelStatus("#promptStatus", problem, true);
    return;
  }
  const prompt = {
    name,
    description: $("#promptDescription").value.trim(),
    prompt: text,
  };
  state = {
    ...state,
    prompts: state.prompts.some((p) => p.name === old)
      ? state.prompts.map((p) => (p.name === old ? prompt : p))
      : [...state.prompts, prompt],
  };
  save();
  panelPromptForm(null);
  render("agents");
  toast(`Saved. Type /${name} in the message box to use it.`);
});
on("#cancelPrompt", "click", () => panelPromptForm(null));
const panelPromptCard = (prompt) =>
  make(
    "div",
    { class: "cardlet" },
    make("strong", { text: `/${prompt.name}` }),
    panelNote(prompt.description || prompt.prompt.slice(0, 160)),
    make(
      "div",
      { class: "row" },
      panelButton(
        "Use",
        () => {
          insertIntoPrompt(`/${prompt.name} `);
          openAssistant(true);
        },
        { "aria-label": `Use /${prompt.name}` },
      ),
      panelIconButton(
        "edit",
        `Edit /${prompt.name}`,
        () => panelPromptForm(prompt),
        { "data-focus": `edit ${prompt.name}` },
      ),
      panelIconButton("trash", `Delete /${prompt.name}`, () => {
        if (panelPromptEdit === prompt.name) panelPromptForm(null);
        panelRemove("prompts", prompt, "Prompt", "agents");
      }),
    ),
  );

renderers.agents = () => {
  const { agents, activeAgent, models, prompts } = state;
  $("#agentsState").textContent = plural(agents.length, "agent");
  panelPaint($("#agentsList"), [agents, activeAgent, models], () =>
    agents.map(panelAgentCard),
  );
  const chosen = $("#agentModel").value;
  fillModelSelect("#agentModel", chosen, { empty: "Same as main model" });
  $("#promptsState").textContent = prompts.length
    ? plural(prompts.length, "prompt")
    : "";
  panelPaint($("#promptsList"), [prompts], () =>
    prompts.length
      ? prompts.map(panelPromptCard)
      : panelNote("No saved prompts yet."),
  );
};

/* ---------- Continue's config file ---------- */
function exportConfigFile() {
  const config = exportConfig({
    ...state,
    models: state.models.map((m) => (panelIsLocal(m) ? panelLocalModel(m) : m)),
    selectedModel: panelMainId(),
  });
  // "local/" is only our own mark; Ollama does not know it.
  for (const model of config.models)
    model.model = model.model.replace(/^local\//, "");
  return panelSaveFile("config.yaml", toYaml(config), "application/yaml");
}
const openConfigImport = () => $("#importConfigFile").click();

/** What a config file would add to `state`: only what is not there yet. */
function panelConfigPlan(config) {
  const warnings = [...config.warnings];
  const models = [];
  const others = new Set();
  for (const m of config.models) {
    const provider = m.provider.toLowerCase();
    const isLocal = ["ollama", "lmstudio", "llama.cpp"].includes(provider);
    if (m.model === "AUTODETECT") continue;
    if (!isLocal && provider !== "openrouter") {
      others.add(m.provider);
      continue;
    }
    const id = isLocal ? `local/${m.model}` : m.model;
    if ([...state.models, ...models].some((known) => known.id === id)) continue;
    const context = m.defaultCompletionOptions.contextLength;
    models.push({
      ...(isLocal
        ? panelLocalEntry(m.model, "Local", "From a config file.", context)
        : {
            id,
            name: m.name,
            description: "From a config file.",
            ...(context ? { context_length: context } : {}),
          }),
    });
  }
  if (others.size)
    warnings.push(
      `This app can only use OpenRouter and local models, so models of ${[...others].join(", ")} were left out.`,
    );
  const rules = [...new Set(config.rules.map((r) => r.trim()))].filter(
    (r) => ![...state.rules, ...panelRulesOff()].includes(r),
  );
  const docs = [];
  for (const { name, startUrl } of config.docs) {
    const url = panelDocUrl(startUrl);
    if (url && ![...state.docs, ...docs].some((d) => d.url === url))
      docs.push({ url, title: name, content: "", when: "" });
  }
  // Same name but other text: keep both, never overwrite.
  const fresh = (list, mine, clean, join, reserved = []) => {
    const added = [];
    for (const raw of list) {
      const item = { ...raw, name: clean(raw.name) };
      if (!item.name) continue;
      const all = [...mine, ...added];
      const same = all.find((v) => panelSameName(v.name, item.name));
      if (same?.prompt === item.prompt) continue;
      const names = [...all.map((v) => v.name), ...reserved];
      added.push({ ...item, name: panelFreeName(item.name, names, join) });
    }
    return added;
  };
  const prompts = fresh(config.prompts, state.prompts, panelPromptName, "-", [
    ...panelPromptTaken,
  ]);
  const agents = fresh(config.agents, state.agents, (name) => name.trim(), " ");
  return { add: { models, rules, docs, prompts, agents }, warnings };
}
async function panelConfigImport(file) {
  let plan;
  try {
    plan = panelConfigPlan(importConfig(await file.text()));
  } catch (error) {
    toast(`Nothing was imported. ${error.message}`, { long: true });
    return;
  }
  const kinds = {
    models: "model",
    rules: "rule",
    docs: "page",
    prompts: "prompt",
    agents: "agent",
  };
  const lines = Object.entries(kinds)
    .filter(([kind]) => plan.add[kind].length)
    .map(([kind, word]) => {
      const names = plan.add[kind].map((v) =>
        kind === "rules" ? v : v.title || v.name,
      );
      const shown = names
        .slice(0, 5)
        .map((v) => v.slice(0, 80))
        .join("; ");
      return `${plural(names.length, word)}: ${shown}${names.length > 5 ? "; …" : ""}`;
    });
  const list = (items) =>
    make(
      "ul",
      { class: "panel-summary" },
      ...items.map((text) => make("li", { text })),
    );
  const body = make(
    "div",
    {},
    make("p", {
      text: lines.length
        ? "This will be added. Nothing you have is replaced."
        : "This file has nothing new for you.",
    }),
    list(lines),
    plan.warnings.length > 0 && make("p", { text: "Please note:" }),
    plan.warnings.length > 0 && list(plan.warnings),
  );
  const yes = await ask({
    title: "Import config",
    body,
    wide: true,
    buttons: lines.length
      ? [
          { label: "Cancel", value: false },
          { label: "Add", value: true, kind: "primary" },
        ]
      : [{ label: "Close", value: false }],
  });
  if (!yes) return;
  state = { ...state };
  for (const kind of Object.keys(kinds))
    state[kind] = [...state[kind], ...plan.add[kind]];
  save();
  render();
  toast(
    plan.add.docs.length
      ? "Config added. Tap Refresh on the new pages to read them."
      : "Config added.",
  );
}
on("#exportConfig", "click", exportConfigFile);
on("#importConfig", "click", openConfigImport);
on("#importConfigFile", "change", async (event) => {
  const input = event.target;
  const [file] = input.files;
  if (file) await panelConfigImport(file);
  input.value = ""; // so the same file can be picked again
});
