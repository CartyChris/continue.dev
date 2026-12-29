/* ---------- shared by the panels ---------- */
/**
 * Fill a box, but only when something in `key` changed. Focus and scroll stay
 * where they were: focus returns to the element with the same data-focus.
 */
const panelPainted = new WeakMap();
function panelPaint(box, key, build) {
  const before = panelPainted.get(box);
  if (before?.length === key.length && key.every((v, i) => v === before[i]))
    return;
  panelPainted.set(box, key);
  const active = document.activeElement;
  const name = box.contains(active) ? active.dataset.focus : "";
  const scroller = box.closest(".scroll");
  const top = scroller?.scrollTop;
  box.replaceChildren(...[build()].flat().filter(Boolean));
  if (name)
    $$("[data-focus]", box)
      .find((node) => node.dataset.focus === name)
      ?.focus({ preventScroll: true });
  if (scroller) scroller.scrollTop = top;
}
const panelButton = (text, onclick, props = {}) =>
  make("button", {
    type: "button",
    class: "secondary",
    text,
    onclick,
    ...props,
  });
const panelIconButton = (name, label, onclick, props = {}) =>
  make(
    "button",
    {
      type: "button",
      class: "ghost panel-icon",
      "aria-label": label,
      title: label,
      onclick,
      ...props,
    },
    icon(name),
  );
const panelNote = (text) => make("p", { class: "muted", text });
const panelMarkdown = (text) => {
  const box = make("div", { class: "panel-text" });
  box.innerHTML = renderMarkdown(text, { highlight: highlightCode });
  return box;
};
function panelStatus(selector, text, bad = false) {
  const line = $(selector);
  line.textContent = text;
  line.classList.toggle("bad", bad);
}
const panelJson = (key, fallback) => {
  try {
    return JSON.parse(localGet(key)) ?? fallback;
  } catch (_) {
    return fallback;
  }
};
/** Give the person a file: the share sheet on phones, else a download. */
async function panelSaveFile(name, text, type) {
  const file = new File([text], name, { type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare) {
    try {
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        return;
      }
    } catch (error) {
      if (isAbort(error)) return;
    }
  }
  const url = URL.createObjectURL(file);
  make("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* ---------- which models there are ---------- */
const panelIsLocal = (model) =>
  model.id.startsWith("local/")
    ? model.id !== "local/ollama"
    : /^(Ollama|Local) · /.test(model.name || "");
/** v2 stored detected models without "local/" in front of their id. */
const panelLocalModel = (model) =>
  model.id.startsWith("local/") ? model : { ...model, id: `local/${model.id}` };
/** The id of the main model as the lists show it, "" when none is chosen. */
const panelMainId = () => {
  if (state.provider === "openrouter") return state.selectedModel;
  return state.localModel ? `local/${state.localModel}` : "";
};
const panelModelName = (id) => modelInfo(id)?.name || id;

const panelRoles = {
  main: { label: "Main", get: panelMainId },
  autocomplete: { label: "Autocomplete", key: "autocompleteModel" },
  judge: { label: "Judge", key: "judgeModel" },
  fallback: { label: "Fallback", key: "fallbackModel" },
};
const panelRoleId = ({ get, key }) => (get ? get() : state[key]);
/** The one way a person's choice of model is stored. */
function panelPickModel(role, id) {
  if (!id) return;
  const isLocal = id.startsWith("local/");
  let note = "";
  if (role !== "main") {
    state = { ...state, [panelRoles[role].key]: id };
  } else {
    state = isLocal
      ? { ...state, provider: "ollama", localModel: id.slice(6) }
      : { ...state, provider: "openrouter", selectedModel: id };
    if (activeAgent()?.model)
      note = ` The agent "${activeAgent().name}" keeps its own model.`;
  }
  if (!isLocal && !sessionKey) note += " Add your OpenRouter key to use it.";
  save();
  render();
  buzz();
  toast(`${panelRoles[role].label} model: ${panelModelName(id)}.${note}`, {
    long: !!note,
  });
}
/** callModel for a given model, whatever the chat is set to. */
function panelCall(id, options) {
  if (!id.startsWith("local/"))
    return callModel({ ...options, provider: "openrouter", model: id });
  // callModel always takes the chosen local model. It reads that before its
  // first await, so it is enough to name another one while it starts.
  const before = state;
  state = { ...state, localModel: id.slice(6) };
  try {
    return callModel({ ...options, provider: "ollama", model: id });
  } finally {
    state = before;
  }
}

/** Fill a <select> with every model. A value not in the list stays a choice. */
function fillModelSelect(select, value, { empty } = {}) {
  const node = typeof select === "string" ? $(select) : select;
  if (!node) return;
  const wanted = value || "";
  const known = wanted === "" || state.models.some((m) => m.id === wanted);
  const key = [state.models, empty, known ? "" : wanted];
  panelPaint(node, key, () => {
    const option = (model) =>
      make("option", { value: model.id, text: model.name || model.id });
    const local = state.models.filter(panelIsLocal);
    const cloud = state.models.filter((m) => !panelIsLocal(m));
    return [
      empty !== undefined && make("option", { value: "", text: empty }),
      !known &&
        make("option", {
          value: wanted,
          text: `${wanted} (not in the catalog)`,
        }),
      local.length &&
        make("optgroup", { label: "On your computer" }, ...local.map(option)),
      make("optgroup", { label: "OpenRouter" }, ...cloud.map(option)),
    ];
  });
  if (node.value !== wanted) node.value = wanted;
}

/* ---------- what a model can do and costs ---------- */
const panelModelsHas = (model, list, name) =>
  Array.isArray(model[list]) && model[list].includes(name);
/** Dollars per token, or null when the provider does not say. */
function panelModelsPrice(model, side) {
  const raw = model.pricing?.[side];
  // OpenRouter gives -1 when the price depends on the model it picks.
  if (raw == null || raw === "" || model.id === "openrouter/auto") return null;
  const price = Number(raw);
  return Number.isFinite(price) && price >= 0 ? price : null;
}
const panelModelsTotal = (model) => {
  const [input, output] = [
    panelModelsPrice(model, "prompt"),
    panelModelsPrice(model, "completion"),
  ];
  return input === null || output === null ? null : input + output;
};
function panelModelsPriceText(model) {
  if (panelIsLocal(model)) return "Runs on your computer";
  const [input, output] = ["prompt", "completion"].map((side) =>
    panelModelsPrice(model, side),
  );
  if (input === null || output === null) return "Price depends on the request";
  if (input + output === 0) return "Free";
  const show = (price) => {
    const million = price * 1e6;
    return `$${million.toFixed(million < 0.1 ? 3 : 2)}`;
  };
  return `${show(input)} in, ${show(output)} out per million tokens`;
}
const panelModelsTests = {
  tools: ["Tools", (m) => panelModelsHas(m, "supported_parameters", "tools")],
  vision: ["Vision", (m) => panelModelsHas(m, "input_modalities", "image")],
  reasoning: [
    "Reasoning",
    (m) => panelModelsHas(m, "supported_parameters", "reasoning"),
  ],
  coding: [
    "Coding",
    (m) =>
      /\bcod(?:e|er|ers|ing)\b|codex|coder|codestral|devstral|programming|software engineering/i.test(
        `${m.id} ${m.name || ""} ${m.description || ""}`,
      ),
  ],
  free: ["Free", (m) => !panelIsLocal(m) && panelModelsTotal(m) === 0],
  local: ["Local", panelIsLocal],
};
const panelModelsSorts = {
  newest: (a, b) => (b.created || 0) - (a.created || 0),
  cheapest: (a, b) =>
    (panelModelsTotal(a) ?? Infinity) - (panelModelsTotal(b) ?? Infinity) || 0,
  context: (a, b) => (b.context_length || 0) - (a.context_length || 0),
};

/* ---------- the catalog ---------- */
const panelCatalogAtKey = "forgepilot-catalog-at";
const panelCatalogDay = 86400000;
let panelCatalogLoading = null;
let panelCatalogProblem = "";
const panelCatalogAt = () => Number(localGet(panelCatalogAtKey)) || 0;

/** Only what the app uses, checked: the list comes from the network. */
function panelCatalogEntry(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id)
    return null;
  const texts = (list) =>
    Array.isArray(list)
      ? list.filter((v) => typeof v === "string").slice(0, 60)
      : [];
  const text = (value, max) =>
    typeof value === "string" ? value.slice(0, max) : "";
  const price = (value) =>
    ["string", "number"].includes(typeof value) ? String(value) : "";
  return {
    id: raw.id.slice(0, 200),
    name: text(raw.name, 200) || raw.id.slice(0, 200),
    description: text(raw.description, 400),
    ...(Number.isFinite(raw.context_length)
      ? { context_length: raw.context_length }
      : {}),
    ...(Number.isFinite(raw.created) ? { created: raw.created } : {}),
    pricing: {
      prompt: price(raw.pricing?.prompt),
      completion: price(raw.pricing?.completion),
    },
    supported_parameters: texts(raw.supported_parameters),
    input_modalities: texts(
      raw.architecture?.input_modalities ?? raw.input_modalities,
    ),
  };
}
/** Fetch the public list of models. Resolves to true when it worked. */
function loadCatalog({ quiet = false } = {}) {
  panelCatalogLoading ||= panelCatalogFetch(quiet).finally(() => {
    panelCatalogLoading = null;
    render("models");
  });
  render("models");
  return panelCatalogLoading;
}
async function panelCatalogFetch(quiet) {
  panelCatalogProblem = "";
  try {
    let response;
    try {
      response = await fetch("https://openrouter.ai/api/v1/models", {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(30000),
      });
    } catch (_) {
      throw new Error("OpenRouter could not be reached.");
    }
    if (!response.ok)
      throw new Error(`OpenRouter answered with error ${response.status}.`);
    const body = await response.json().catch(() => null);
    const found = new Map();
    for (const raw of Array.isArray(body?.data) ? body.data : []) {
      const model = panelCatalogEntry(raw);
      if (model && !model.id.startsWith("local/")) found.set(model.id, model);
    }
    if (!found.size) throw new Error("OpenRouter sent an empty list.");
    // Read the state only now: local models may have been found meanwhile.
    const builtIn = defaults.models.filter((m) => !found.has(m.id));
    const local = state.models.filter(panelIsLocal).map(panelLocalModel);
    state = { ...state, models: [...found.values(), ...builtIn, ...local] };
    localSet(panelCatalogAtKey, String(Date.now()));
    save();
    render();
    return true;
  } catch (error) {
    panelCatalogProblem = `${error.message} The list you have stays in use.`;
    if (!quiet) toast(panelCatalogProblem, { long: true });
    return false;
  }
}
when("view", (name) => {
  const age = Date.now() - panelCatalogAt();
  if (name === "models" && (age > panelCatalogDay || age < 0))
    loadCatalog({ quiet: true });
});

/* ---------- local models ---------- */
/** { base, url } for what a person typed, or null when it is no address. */
function panelLocalAddress(text) {
  const raw = text.trim();
  if (!raw) return null;
  try {
    const url = new URL(
      /^[a-z][\w+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`,
    );
    if (!/^https?:$/.test(url.protocol) || url.username || url.password)
      return null;
    const path = url.pathname.replace(/\/(?:v1|api)(?:\/.*)?$/, "");
    const base = url.origin + (path.endsWith("/") ? path.slice(0, -1) : path);
    return { base, url: `${base}/v1/chat/completions` };
  } catch (_) {
    return null;
  }
}
function panelLocalSetAddress(text) {
  const address = panelLocalAddress(text);
  if (!address) {
    panelStatus(
      "#localStatus",
      "That is not a web address. Try http://127.0.0.1:11434",
      true,
    );
    return false;
  }
  if (address.url !== state.ollamaUrl) {
    state = { ...state, ollamaUrl: address.url };
    save();
    panelStatus("#localStatus", "Address saved.");
  }
  $("#ollamaUrl").value = address.base;
  return true;
}
const panelLocalEntry = (name, label, description, context) => ({
  id: `local/${name}`,
  name: `${label} · ${name}`,
  ...(Number.isFinite(context) ? { context_length: context } : {}),
  pricing: { prompt: "0", completion: "0" },
  supported_parameters: ["temperature", "top_p", "max_tokens", "tools"],
  input_modalities: ["text"],
  description,
});
async function panelLocalList(base) {
  let reached = false;
  const read = async (path) => {
    try {
      const response = await fetch(base + path, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(8000),
      });
      reached = true;
      return response.ok ? await response.json() : null;
    } catch (_) {
      return null;
    }
  };
  const entries = (list, name) =>
    (Array.isArray(list) ? list : []).filter(
      (entry) => entry && typeof entry[name] === "string" && entry[name],
    );
  const tags = entries((await read("/api/tags"))?.models, "name");
  let models = tags.map((m) => {
    const size = m.size > 0 ? ` ${(m.size / 1e9).toFixed(1)} GB.` : "";
    return panelLocalEntry(m.name, "Ollama", `Runs in Ollama.${size}`);
  });
  if (!models.length)
    models = entries((await read("/v1/models"))?.data, "id").map((m) =>
      panelLocalEntry(
        m.id,
        "Local",
        "Runs on your local server.",
        m.context_length,
      ),
    );
  return { models, reached };
}
let panelLocalLooking = null;
/** Ask the local server for its models. Resolves to how many it has. */
function detectLocal() {
  panelLocalLooking ||= panelLocalDetect().finally(() => {
    panelLocalLooking = null;
    render("models");
  });
  render("models");
  return panelLocalLooking;
}
async function panelLocalDetect() {
  const address = panelLocalAddress(state.ollamaUrl);
  panelStatus("#localStatus", "Looking…");
  const { models, reached } = address
    ? await panelLocalList(address.base)
    : { models: [] };
  if (!models.length) {
    const problem = reached
      ? `${address.base} answered but has no models yet. Install one there, then try again.`
      : networkProblem("ollama", state.ollamaUrl);
    panelStatus("#localStatus", problem, true);
    toast(problem, { long: true });
    return 0;
  }
  const others = state.models.filter(
    (m) => !panelIsLocal(m) && m.id !== "local/ollama",
  );
  state = {
    ...state,
    models: [...others, ...models],
    localModel: state.localModel || models[0].id.slice(6),
  };
  save();
  render();
  const text = `Found ${plural(models.length, "local model")}.`;
  panelStatus("#localStatus", `${text} In use: ${state.localModel}.`);
  toast(text);
  return models.length;
}
/** v2 kept a detected model as the main one, without "local/". */
when("boot", () => {
  const chosen = state.selectedModel;
  const info = modelInfo(chosen);
  const wasLocal =
    (chosen.startsWith("local/") && chosen !== "local/ollama") ||
    (info && panelIsLocal(info));
  if (
    !wasLocal &&
    !state.models.some((m) => panelIsLocal(m) && !m.id.startsWith("local/"))
  )
    return;
  state = {
    ...state,
    models: state.models.map((m) => (panelIsLocal(m) ? panelLocalModel(m) : m)),
    ...(wasLocal
      ? {
          selectedModel: defaults.selectedModel,
          localModel: state.localModel || chosen.replace(/^local\//, ""),
        }
      : {}),
  };
  save();
  render();
});

/* ---------- the key ---------- */
let panelKeyReplacing = false;
function panelKeySave() {
  const field = $("#openRouterKey");
  const key = field.value.trim();
  if (!key) return;
  if (!/^[\x21-\x7e]+$/.test(key)) {
    panelStatus("#keyStatus", "A key has no spaces or special letters.", true);
    return;
  }
  setKey(key);
  field.value = "";
  panelKeyReplacing = false;
  render();
  panelStatus(
    "#keyStatus",
    key.startsWith("sk-or-")
      ? "Key saved."
      : "Key saved, but OpenRouter keys start with sk-or-. Tap Test key to check it.",
  );
  if (state.provider !== "openrouter")
    toast("Key saved. Chats still use your local model.", {
      action: "Use OpenRouter",
      run: () => {
        state = { ...state, provider: "openrouter" };
        save();
        render();
      },
    });
}
async function panelKeyTest() {
  const key = sessionKey;
  const button = $("#testKey");
  button.disabled = true;
  panelStatus("#keyStatus", "Testing…");
  let text;
  let bad = true;
  try {
    const response = await fetch("https://openrouter.ai/api/v1/key", {
      headers: { Authorization: `Bearer ${key}` },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 401 || response.status === 403)
      text = "OpenRouter does not accept this key. Replace it with a new one.";
    else if (!response.ok)
      text = `OpenRouter answered with error ${response.status}. Try again later.`;
    else {
      bad = false;
      const data = (await response.json().catch(() => null))?.data;
      const { usage, limit } = data || {};
      const used = Number.isFinite(usage)
        ? ` Used so far: ${money(usage)}.`
        : "";
      const most = Number.isFinite(limit)
        ? ` Limit: ${money(limit)}.`
        : limit === null
          ? " No limit is set."
          : "";
      text = `The key works.${used}${most}`;
    }
  } catch (_) {
    text = "OpenRouter could not be reached. Check your connection.";
  }
  button.disabled = false;
  if (key === sessionKey) panelStatus("#keyStatus", text, bad);
}
on("#saveKey", "click", panelKeySave);
on("#openRouterKey", "keydown", (event) => {
  if (event.key === "Enter") panelKeySave();
});
on("#replaceKey", "click", () => {
  panelKeyReplacing = true;
  render("models");
  $("#openRouterKey").focus();
});
on("#cancelKey", "click", () => {
  panelKeyReplacing = false;
  $("#openRouterKey").value = "";
  render("models");
});
on("#testKey", "click", panelKeyTest);
on("#clearKey", "click", () => {
  setKey("");
  panelKeyReplacing = false;
  render();
  panelStatus("#keyStatus", "The key is gone from this device.");
});
on("#rememberKey", "change", (event) => {
  state = { ...state, rememberKey: event.target.checked };
  storeKeyChoice();
  save();
  panelStatus(
    "#keyStatus",
    state.rememberKey
      ? "Keys are now remembered on this device."
      : "Keys are now kept only until this page closes.",
  );
});
on("#ollamaUrl", "change", (event) => panelLocalSetAddress(event.target.value));
for (const button of $$("[data-local-port]"))
  on(button, "click", () =>
    panelLocalSetAddress(`http://127.0.0.1:${button.dataset.localPort}`),
  );
on("#detectLocal", "click", () => {
  if (panelLocalSetAddress($("#ollamaUrl").value)) detectLocal();
});
on("#connectOpenRouter", "click", () => loadCatalog());

/* ---------- the list ---------- */
const panelCatalogStep = 40;
const panelCatalogView = { query: "", on: new Set(), shown: panelCatalogStep };
const panelCatalogRedraw = (change) => {
  change();
  panelCatalogView.shown = panelCatalogStep;
  render("models");
};
on("#modelSearch", "input", (event) =>
  panelCatalogRedraw(() => (panelCatalogView.query = event.target.value)),
);
on("#modelSort", "change", (event) =>
  panelCatalogRedraw(() => {
    state = { ...state, catalogFilter: event.target.value };
    save();
  }),
);
on("#moreModels", "click", () => {
  panelCatalogView.shown += panelCatalogStep;
  render("models");
});
const panelCatalogSort = () =>
  Object.hasOwn(panelModelsSorts, state.catalogFilter)
    ? state.catalogFilter
    : "newest";
function panelCatalogMatches() {
  const words = panelCatalogView.query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return state.models
    .filter((m) => {
      const text =
        `${m.id} ${m.name || ""} ${m.description || ""}`.toLowerCase();
      return (
        words.every((word) => text.includes(word)) &&
        [...panelCatalogView.on].every((name) => panelModelsTests[name][1](m))
      );
    })
    .sort(panelModelsSorts[panelCatalogSort()]);
}
function panelModelsMenu(id) {
  openSheet(
    Object.entries(panelRoles).map(([role, { label }]) => ({
      label: `Use as ${label.toLowerCase()} model`,
      run: () => panelPickModel(role, id),
    })),
  );
}
function panelModelsCard(model, main) {
  const used = model.id === main;
  const name = model.name || model.id;
  const badges = Object.entries(panelModelsTests)
    .filter(([, [, test]]) => test(model))
    .map(([, [label]]) => make("span", { class: "cap", text: label }));
  return make(
    "div",
    {
      class: `model-card${used ? " selected" : ""}`,
      "data-model": model.id,
    },
    make("strong", { text: name }),
    make("span", { class: "muted", text: model.id }),
    model.description && panelNote(model.description),
    make("span", { class: "price", text: panelModelsPriceText(model) }),
    make(
      "div",
      {},
      model.context_length > 0 &&
        make("span", {
          class: "cap",
          text: `${tokenText(model.context_length)} context`,
        }),
      ...badges,
    ),
    make(
      "div",
      { class: "row" },
      used
        ? make("span", { class: "pill", text: "In use" })
        : panelButton("Use", () => panelPickModel("main", model.id), {
            "aria-label": `Use ${name}`,
            "data-focus": `use ${model.id}`,
          }),
      panelIconButton(
        "more",
        `More uses for ${name}`,
        () => panelModelsMenu(model.id),
        { "data-focus": `more ${model.id}` },
      ),
    ),
  );
}
renderers.models = () => {
  const held = !!sessionKey;
  const form = !held || panelKeyReplacing;
  $("#keyHeld").classList.toggle("hidden", !held || panelKeyReplacing);
  $("#keyForm").classList.toggle("hidden", !form);
  $("#cancelKey").classList.toggle("hidden", !held);
  $("#keyEnding").textContent =
    sessionKey.length > 12
      ? `Key ending in …${sessionKey.slice(-4)}`
      : held
        ? "A key is saved"
        : "";
  $("#rememberKey").checked = state.rememberKey;
  const address = $("#ollamaUrl");
  if (document.activeElement !== address)
    address.value = panelLocalAddress(state.ollamaUrl)?.base ?? state.ollamaUrl;
  $("#detectLocal").disabled = !!panelLocalLooking;
  $("#connectOpenRouter").disabled = !!panelCatalogLoading;
  const at = panelCatalogAt();
  $("#catalogState").textContent = panelCatalogLoading
    ? "Loading the list…"
    : panelCatalogProblem ||
      (at ? `Updated ${new Date(at).toLocaleString()}` : "Not loaded yet");
  const sort = $("#modelSort");
  if (sort.value !== panelCatalogSort()) sort.value = panelCatalogSort();

  const chosen = Object.values(panelRoles).map(panelRoleId);
  const main = chosen[0];
  panelPaint($("#modelRoles"), [state.models, ...chosen], () =>
    Object.values(panelRoles).map(({ label }, i) =>
      make(
        "div",
        { class: "panel-line" },
        make(
          "span",
          {},
          make("span", { class: "muted", text: `${label}: ` }),
          chosen[i] ? panelModelName(chosen[i]) : "none chosen yet",
        ),
        chosen[i] &&
          !modelInfo(chosen[i]) &&
          make("span", { class: "pill", text: "Not in the catalog" }),
      ),
    ),
  );
  const wanted = [...panelCatalogView.on].join();
  panelPaint($("#modelFilters"), [wanted], () =>
    Object.entries(panelModelsTests).map(([name, [label]]) => {
      const active = panelCatalogView.on.has(name);
      return panelButton(
        label,
        () =>
          panelCatalogRedraw(() =>
            active
              ? panelCatalogView.on.delete(name)
              : panelCatalogView.on.add(name),
          ),
        {
          class: `chip${active ? " active" : ""}`,
          "aria-pressed": String(active),
          "data-filter": name,
          "data-focus": name,
        },
      );
    }),
  );
  const { query, shown } = panelCatalogView;
  const key = [state.models, main, wanted, query, shown, panelCatalogSort()];
  panelPaint($("#modelGrid"), key, () => {
    const found = panelCatalogMatches();
    $("#modelCountLine").textContent =
      `${found.length} of ${plural(state.models.length, "model")}`;
    const left = found.length - shown;
    $("#moreModels").classList.toggle("hidden", left <= 0);
    $("#moreModels").textContent =
      `Show ${Math.min(left, panelCatalogStep)} more (${left} left)`;
    if (!found.length)
      return panelNote("No model matches. Remove a filter or search less.");
    return found.slice(0, shown).map((model) => panelModelsCard(model, main));
  });
};

/* ---------- a better model for this task ---------- */
const panelSuggestNeeds = [
  [
    "code",
    /\b(?:code|coding|refactor|bugs?|debug|function|component|class|compile|typescript|javascript|python|swift|rust|html|css|sql|regex|api|unit tests?|stack trace)\b|```/i,
  ],
  [
    "reasoning",
    /\b(?:why|prove|plan|architecture|design|compare|trade-?offs?|reason|analy[sz]e|algorithm|step by step|race condition|deadlock)\b/i,
  ],
  ["images", /\b(?:image|screenshot|photo|picture|mock-?up|diagram in)\b/i],
  ["quick", /\b(?:quick|quickly|brief|short answer|one line|tl;?dr)\b/i],
  [
    "long",
    /\b(?:whole|entire|all)\s+(?:the\s+)?(?:project|repo|repository|codebase|files|book|document)\b/i,
  ],
];
const panelSuggestSmall =
  /\b(?:mini|flash|lite|nano|haiku|small|instant|turbo|[1-9]b)\b/i;
/**
 * A better model for `text`, or null when none clearly beats the current one:
 * { id, reason }.
 */
function suggestModel(text) {
  const size = estimateTokens(text);
  const needs = new Set(
    panelSuggestNeeds
      .filter(([, words]) => words.test(text))
      .map(([name]) => name),
  );
  if (size > 20000) needs.add("long");
  if (!needs.size) return null;
  const { routing } = state.settings;
  const room = size + 4000;
  const score = (m) => {
    const local = panelIsLocal(m);
    const [, isCoder] = panelModelsTests.coding;
    const price = local ? 0 : panelModelsTotal(m);
    const small = panelSuggestSmall.test(`${m.id} ${m.name || ""}`);
    let points = 0;
    if (m.context_length && m.context_length < room) points -= 20;
    if (needs.has("images") && !panelModelsTests.vision[1](m)) points -= 20;
    if (needs.has("code") && isCoder(m)) points += 3;
    if (needs.has("reasoning") && panelModelsTests.reasoning[1](m)) points += 3;
    if (needs.has("long"))
      points += Math.min(3, Math.log2((m.context_length || 32000) / 32000));
    if (needs.has("quick") && small) points += 2;
    if (routing === "latency" && small) points += 2;
    // From 0 for a free model to 4 at about 100 dollars per million tokens.
    const cost = price === null ? 2 : Math.log10(1 + price * 1e6 * 100);
    const weight = routing === "price" ? 1.5 : needs.has("quick") ? 0.7 : 0.25;
    return points - Math.min(cost, 4) * weight;
  };
  const usable = (m) =>
    m.id !== "local/ollama" &&
    (panelIsLocal(m) || (!!sessionKey && routing !== "privacy"));
  const main = panelMainId();
  const current = modelInfo(main);
  // Nothing is known about a model outside the list, so do not judge it.
  if (main && !current) return null;
  let best = null;
  let bestScore = current ? score(current) + 1.5 : -10;
  if (current && !panelIsLocal(current) && routing === "privacy")
    bestScore = -10;
  for (const model of state.models) {
    if (model.id === main || !usable(model)) continue;
    const points = score(model);
    if (points > bestScore) [best, bestScore] = [model, points];
  }
  if (!best) return null;
  const good = [
    needs.has("images") && "reads images",
    needs.has("code") && panelModelsTests.coding[1](best) && "is made for code",
    needs.has("reasoning") &&
      panelModelsTests.reasoning[1](best) &&
      "thinks before it answers",
    needs.has("long") &&
      best.context_length &&
      `reads up to ${tokenText(best.context_length)} tokens`,
    (needs.has("quick") || routing === "latency") &&
      panelSuggestSmall.test(`${best.id} ${best.name || ""}`) &&
      "is small and quick",
    routing === "privacy" && "keeps your text on your computer",
  ].filter(Boolean);
  const why = good.length
    ? `It ${good.join(" and ")}.`
    : current && current.context_length < room
      ? "It has room for all of this text."
      : "It costs less than the one in use.";
  return { id: best.id, reason: `${why} ${panelModelsPriceText(best)}.` };
}
