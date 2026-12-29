import { parseYaml } from "./yaml.mjs";

const configRoles = [
  "chat",
  "autocomplete",
  "embed",
  "rerank",
  "edit",
  "apply",
  "summarize",
  "subagent",
];
const configNumbers = {
  contextLength: [1, 1e8],
  maxTokens: [1, 1e8],
  temperature: [0, 2],
  topP: [0, 1],
  topK: [0, 1e6],
};
const CONFIG_NAME = 200;
const CONFIG_TEXT = 20000;
const configMax = {
  models: 200,
  rules: 100,
  docs: 100,
  prompts: 100,
  agents: 50,
};

const configIsObject = (v) =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const configList = (v) => (Array.isArray(v) ? v : []);
const configGet = (o, ...names) => {
  const name = names.find((n) => Object.hasOwn(o, n) && o[n] != null);
  return name === undefined ? undefined : o[name];
};
const configText = (v, max) =>
  typeof v === "string" && v.trim() ? v.slice(0, max) : "";
const configUrl = (v) => {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    const url = new URL(v);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
};
const configOptions = (raw) => {
  const out = {};
  for (const [name, [min, max]] of Object.entries(configNumbers)) {
    const v = configIsObject(raw) ? configGet(raw, name) : undefined;
    if (typeof v === "number" && v >= min && v <= max) out[name] = v;
  }
  return out;
};

/** The object for Continue's config.yaml; pass it to toYaml. */
export function exportConfig(state) {
  const { selectedModel, autocompleteModel } = state;
  const used = (m) => m.id === selectedModel || m.id === autocompleteModel;
  const all = configList(state.models).filter((m) => configText(m?.id, 1));
  const models = [...all.filter(used), ...all.filter((m) => !used(m))]
    .slice(0, 50)
    .map((m) => {
      const name = configText(m.name, CONFIG_NAME) || m.id;
      const isPlaceholder = m.id === "local/ollama";
      // Models found on the local runtime are only marked in their name.
      const isLocal = isPlaceholder || /^(Ollama|Local) · /.test(name);
      const roles = [];
      if (m.id === selectedModel || m.id !== autocompleteModel)
        roles.push("chat", "edit", "apply");
      if (m.id === autocompleteModel) roles.push("autocomplete");
      return {
        name,
        provider: isLocal ? "ollama" : "openrouter",
        model: isPlaceholder ? "AUTODETECT" : m.id,
        roles,
        defaultCompletionOptions: configOptions({
          ...state.settings,
          contextLength: m.context_length,
        }),
      };
    });
  return {
    name: "ForgePilot Local",
    version: "3.0.0",
    schema: "v1",
    models,
    rules: configList(state.rules).filter((r) => configText(r, 1)),
    docs: configList(state.docs)
      .filter((d) => configUrl(d?.url))
      .map((d) => ({
        name: configText(d.name, CONFIG_NAME) || configUrl(d.url).hostname,
        startUrl: d.url,
      })),
    prompts: configList(state.prompts)
      .filter((p) => configText(p?.name, 1) && configText(p.prompt, 1))
      .map((p) => ({
        name: p.name,
        description: configText(p.description, CONFIG_TEXT),
        prompt: p.prompt,
      })),
  };
}

const configParse = (text) => {
  if (typeof text !== "string" || !text.trim())
    throw new Error("This config file is empty.");
  if (text.length > 1e6) throw new Error("This config file is too large.");
  let root;
  try {
    root = JSON.parse(text);
  } catch {
    // JSON.parse quotes the text, which may hold a key: drop its message.
    root = parseYaml(text);
  }
  if (!configIsObject(root))
    throw new Error("This is not a Continue config file.");
  return root;
};

export function importConfig(text) {
  const root = configParse(text);
  const warnings = [];

  // Runs `read` on each entry; a returned string says why it is left out.
  const collect = (kind, raw, read) => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
      warnings.push(`"${kind}" is not a list and was left out.`);
      return [];
    }
    const max = configMax[kind];
    if (raw.length > max)
      warnings.push(
        `Only the first ${max} of ${raw.length} ${kind} were read.`,
      );
    const out = [];
    raw.slice(0, max).forEach((entry, i) => {
      const result =
        configIsObject(entry) && Object.hasOwn(entry, "uses")
          ? "it points to a block on Continue's hub"
          : read(entry);
      if (typeof result === "string")
        warnings.push(`Entry ${i + 1} in "${kind}" was left out: ${result}.`);
      else out.push(result);
    });
    return out;
  };
  const readText = (value, max, where) => {
    const out = configText(value, max);
    if (out && value.length > max)
      warnings.push(`${where} was shortened to ${max} characters.`);
    return out;
  };

  const readModel = (role) => (m) => {
    if (!configIsObject(m)) return "it is not a model";
    const model = configGet(m, "model");
    const provider = configGet(m, "provider");
    if (!configText(model, 1) || model.length > CONFIG_NAME)
      return "it has no usable model id";
    if (!configText(provider, 1) || provider.length > CONFIG_NAME)
      return "it has no usable provider";
    const name =
      configText(configGet(m, "name", "title"), CONFIG_NAME) || model;
    if (configGet(m, "apiKey"))
      warnings.push(
        `The API key of "${name}" was not imported. Enter it in the app instead.`,
      );
    const roles = configGet(m, "roles");
    return {
      name,
      provider,
      model,
      roles: Array.isArray(roles)
        ? configRoles.filter((r) => roles.includes(r))
        : [role],
      defaultCompletionOptions: configOptions({
        contextLength: configGet(m, "contextLength"),
        ...configOptions(
          configGet(m, "defaultCompletionOptions", "completionOptions"),
        ),
      }),
    };
  };
  const readRule = (r) => {
    const rule = readText(
      configIsObject(r) ? configGet(r, "rule") : r,
      CONFIG_TEXT,
      "A rule",
    );
    return rule ? { rule } : "it has no text";
  };
  const readDoc = (d) => {
    const raw = configIsObject(d) ? configGet(d, "startUrl", "url") : d;
    const url = configUrl(raw);
    if (!url) return "it has no web address";
    const title = configIsObject(d) ? configGet(d, "name", "title") : "";
    return {
      name: configText(title, CONFIG_NAME) || url.hostname,
      startUrl: raw,
    };
  };
  const readPrompt = (p) => {
    if (!configIsObject(p)) return "it is not a prompt";
    const name = configText(configGet(p, "name"), CONFIG_NAME);
    const prompt = readText(configGet(p, "prompt"), CONFIG_TEXT, "A prompt");
    if (!name || !prompt) return "it needs a name and a prompt";
    const description = configText(configGet(p, "description"), 500);
    return { name, description, prompt };
  };
  const readAgent = (a) => {
    const name =
      configIsObject(a) && configText(configGet(a, "name"), CONFIG_NAME);
    if (!name) return "it has no name";
    return {
      name,
      prompt: readText(configGet(a, "prompt"), CONFIG_TEXT, "An agent"),
      model: configText(configGet(a, "model"), CONFIG_NAME),
    };
  };

  const models = collect(
    "models",
    configGet(root, "models"),
    readModel("chat"),
  );
  // config.json keeps the autocomplete model, prompts and rules elsewhere.
  const tab = configGet(root, "tabAutocompleteModel");
  if (tab !== undefined)
    models.push(...collect("models", [tab].flat(), readModel("autocomplete")));
  const rules = collect("rules", configGet(root, "rules"), readRule);
  const system = configGet(root, "systemMessage");
  if (system !== undefined) rules.push(...collect("rules", [system], readRule));
  return {
    models,
    rules: rules.map((r) => r.rule),
    docs: collect("docs", configGet(root, "docs"), readDoc),
    prompts: collect(
      "prompts",
      configGet(root, "prompts", "customCommands"),
      readPrompt,
    ),
    agents: collect("agents", configGet(root, "agents"), readAgent),
    warnings,
  };
}
