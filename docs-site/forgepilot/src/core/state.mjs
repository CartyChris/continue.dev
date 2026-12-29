// The saved state: defaults, checked loading, workspace files, storage limits.
import { newSessionId, titleFrom, trimCheckpoints } from "./sessions.mjs";
import { normalizePath } from "./workspace.mjs";

export const STATE_VERSION = 3;

const stateEnums = {
  mode: ["chat", "plan", "edit", "agent"],
  provider: ["ollama", "openrouter"],
  catalogFilter: [
    "newest",
    "overall",
    "coding",
    "reasoning",
    "fastest",
    "cheapest",
    "context",
    "multimodal",
    "tools",
    "free",
  ],
  reasoning: ["off", "low", "medium", "high", "maximum"],
  routing: ["quality", "latency", "price", "privacy"],
  fallback: ["ask", "auto-fallback", "stop"],
  retention: ["session", "30 days", "forever"],
  theme: ["dark", "light"],
};
const statePolicies = ["auto", "ask", "off"];
// [min, max, whole numbers only]
const stateRanges = {
  temperature: [0, 2],
  topP: [0, 1],
  topK: [0, 1000, true],
  maxTokens: [1, 1e6, true],
  contextSize: [1, 1e7, true],
  seed: [0, Number.MAX_SAFE_INTEGER, true],
  maxSteps: [1, 100, true],
  spendLimit: [0, 10000],
  fontSize: [10, 28, true],
};
const stateRoles = ["user", "assistant", "tool", "system"];
const stateBigImage = 200 * 1024;

export function defaultState({ files = {}, models = [], agents = [] } = {}) {
  return {
    version: STATE_VERSION,
    active: Object.keys(files)[0] ?? "",
    mode: "chat",
    provider: "ollama",
    selectedModel: "openrouter/auto",
    fallbackModel: "openrouter/free",
    autocompleteModel: "openrouter/free",
    judgeModel: "openrouter/auto",
    localModel: "",
    models: structuredClone(models),
    catalogFilter: "newest",
    history: [],
    research: [],
    docs: [],
    rules: ["Prefer concise, production-ready code with brief explanations."],
    agents: structuredClone(agents),
    activeAgent: agents[0]?.name ?? "Default",
    prompts: [],
    rememberKey: false,
    ollamaUrl: "http://127.0.0.1:11434/v1/chat/completions",
    settings: {
      temperature: 0.4,
      topP: 0.9,
      topK: 40,
      maxTokens: 8192,
      contextSize: 128000,
      seed: 0,
      reasoning: "medium",
      routing: "quality",
      fallback: "ask",
      approval: true,
      writes: false,
      autoTest: false,
      compact: false,
      animations: true,
      retention: "30 days",
      stream: true,
      haptics: true,
      syntax: false,
      theme: "dark",
      maxSteps: 24,
      spendLimit: 0,
      toolPolicy: { read: "auto", write: "ask", run: "ask" },
      wrap: false,
      fontSize: 13,
      previewNetwork: false,
    },
    files: { ...files },
    pinned: [],
    openTabs: [],
    pendingDiff: null,
    undoStack: {},
    convo: [],
    ctx: [],
    sessions: [],
    sessionId: null,
    checkpoints: [],
    imagesEnabled: true,
  };
}

const stateIsObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const stateText = (value, fallback = "") =>
  typeof value === "string" ? value : fallback;
const stateStrings = (value) =>
  Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
const stateObjects = (value) =>
  Array.isArray(value) ? value.filter(stateIsObject) : [];

const stateNumber = (value, fallback, [min, max, whole] = [0, Infinity]) => {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, whole ? Math.round(n) : n));
};

// A checked copy of an object keyed by paths, and how many entries were lost.
const statePaths = (raw, isValid) => {
  const clean = new Map();
  let lost = 0;
  for (const [name, value] of Object.entries(raw)) {
    const path = isValid(value) ? normalizePath(name) : null;
    if (path === null) lost++;
    else {
      if (clean.has(path)) lost++;
      // When two names clean to the same path, the one already clean wins.
      if (!clean.has(path) || path === name) clean.set(path, value);
    }
  }
  return { files: Object.fromEntries(clean), lost };
};
const stateIsText = (value) => typeof value === "string";
const stateLostNote = (lost) =>
  lost === 1
    ? "1 file with an unusable name or content was left out."
    : `${lost} files with unusable names or contents were left out.`;

const stateSafeUrl = (url) =>
  !/^(?:javascript|data|vbscript|blob|file):/i.test(
    url.replace(/[\u0000-\u0020]/g, ""),
  );

// Images are data: URLs, or objects with one in `url`. Anything else could make
// the page load a remote address from someone else's file.
const stateImageUrl = (image) =>
  stateText(stateIsObject(image) ? image.url : image);

const stateMentions = (raw) =>
  stateStrings(raw)
    .slice(0, 50)
    .map((token) => token.slice(0, 500));
const stateToolLine = (line) =>
  Object.fromEntries(
    Object.entries(line)
      .filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
      .map(([key, v]) => [key, typeof v === "string" ? v.slice(0, 4000) : v]),
  );

// What an agent run changed, for its Undo: the restore point, and for each path
// the mark of what the run left there.
const stateRun = (raw) => {
  const files = (Array.isArray(raw?.files) ? raw.files : [])
    .filter((f) => Array.isArray(f) && f.length === 2 && f.every(stateIsText))
    .slice(0, 2000);
  return stateText(raw?.point) && files.length
    ? { point: raw.point, files }
    : null;
};

const stateMessages = (raw, fallbackAt, isNested = false) =>
  stateObjects(raw)
    .map((m) => {
      const role = m.role === "ai" ? "assistant" : m.role;
      if (!stateRoles.includes(role) || typeof m.content !== "string")
        return null;
      const out = {
        role,
        content: m.content,
        at: stateNumber(m.at, fallbackAt),
      };
      const images = (Array.isArray(m.images) ? m.images : []).filter((i) =>
        /^data:image\//i.test(stateImageUrl(i)),
      );
      if (Array.isArray(m.ctx)) out.ctx = stateMentions(m.ctx);
      if (["chat", "plan", "edit", "agent"].includes(m.mode)) out.mode = m.mode;
      if (images.length) out.images = images;
      if (typeof m.model === "string") out.model = m.model.slice(0, 200);
      if (typeof m.cost === "number") out.cost = stateNumber(m.cost, 0);
      if (typeof m.reasoning === "string") out.reasoning = m.reasoning;
      if (Array.isArray(m.tools))
        out.tools = stateObjects(m.tools).map(stateToolLine);
      if (typeof m.file === "string") out.file = m.file.slice(0, 1000);
      const run = stateRun(m.run);
      if (run) out.run = run;
      const earlier =
        isNested || !Array.isArray(m.earlier)
          ? []
          : stateMessages(m.earlier, fallbackAt, true);
      if (earlier.length) out.earlier = earlier;
      // It was still being written when the page went away.
      if (m.live === true)
        out.tools = [
          ...(out.tools ?? []).map((step) =>
            step.state === "running" ? { ...step, state: "stopped" } : step,
          ),
          { state: "note", title: "Interrupted" },
        ];
      return out;
    })
    .filter(Boolean)
    .slice(-200);

const stateSessions = (raw) => {
  const ids = new Set();
  return stateObjects(raw).map((s) => {
    const updatedAt = stateNumber(s.updatedAt, Date.now());
    const id = stateText(s.id) && !ids.has(s.id) ? s.id : newSessionId();
    ids.add(id);
    return {
      id,
      title: stateText(s.title).slice(0, 200) || "New chat",
      createdAt: stateNumber(s.createdAt, updatedAt),
      updatedAt,
      mode: stateEnums.mode.includes(s.mode) ? s.mode : "chat",
      messages: stateMessages(s.messages, updatedAt),
      cost: stateNumber(s.cost, 0),
    };
  });
};

// v2 and v1.2 kept one conversation in `convo`.
const stateSessionsOf = (raw) => {
  if (Array.isArray(raw.sessions)) return stateSessions(raw.sessions);
  const messages = stateMessages(raw.convo, Date.now());
  if (!messages.length) return [];
  const title = titleFrom(messages.find((m) => m.role === "user")?.content);
  return stateSessions([{ title, mode: raw.mode, messages }]);
};
const stateSessionId = (id, sessions) =>
  sessions.some((s) => s.id === id)
    ? id
    : ([...sessions].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null);

// Each checkpoint builds on the one before, so the first bad one ends the list.
const stateCheckpoints = (raw) => {
  const out = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!stateIsObject(c) || !stateText(c.id) || !stateIsObject(c.set)) break;
    out.push({
      id: c.id,
      label: stateText(c.label),
      at: stateNumber(c.at, 0),
      set: statePaths(c.set, stateIsText).files,
      removed: stateStrings(c.removed),
    });
  }
  return trimCheckpoints(out);
};

const stateModels = (raw) =>
  stateObjects(raw)
    .filter((m) => stateText(m.id))
    .map((m) => {
      const checks = {
        name: stateIsText,
        description: stateIsText,
        context_length: Number.isFinite,
        pricing: stateIsObject,
        architecture: stateIsObject,
        supported_parameters: Array.isArray,
        input_modalities: Array.isArray,
      };
      return Object.fromEntries(
        Object.entries(m).filter(
          ([key, value]) => !Object.hasOwn(checks, key) || checks[key](value),
        ),
      );
    });

// v2 marked the models it found on the computer only by their name.
const stateOldLocals = (state, base) => {
  const { models } = state;
  const old = new Set(
    models
      .filter(
        ({ id, name }) =>
          !id.startsWith("local/") && /^(?:Ollama|Local) · /.test(name ?? ""),
      )
      .map((m) => m.id),
  );
  const fix = (id) => (old.has(id) ? `local/${id}` : id);
  const known = new Set(models.map((m) => m.id));
  const main = fix(state.selectedModel);
  const isLocal = main.startsWith("local/") && main !== "local/ollama";
  return {
    ...state,
    models: models
      .filter(({ id }) => !old.has(id) || !known.has(fix(id)))
      .map((m) => (old.has(m.id) ? { ...m, id: fix(m.id) } : m)),
    selectedModel: isLocal ? base.selectedModel : state.selectedModel,
    localModel: state.localModel || (isLocal ? main.slice(6) : ""),
    fallbackModel: fix(state.fallbackModel),
    autocompleteModel: fix(state.autocompleteModel),
    judgeModel: fix(state.judgeModel),
    agents: state.agents.map((a) => ({ ...a, model: fix(a.model) })),
  };
};

// Lists that a workspace file may also carry.
const stateLists = {
  rules: stateStrings,
  docs: (raw) =>
    stateObjects(raw)
      .filter((d) => stateText(d.url) && stateSafeUrl(d.url))
      .map((d) => ({
        url: d.url,
        ...(typeof d.title === "string" ? { title: d.title } : {}),
        content: stateText(d.content),
        when: stateText(d.when),
      })),
  agents: (raw) =>
    stateObjects(raw)
      .filter((a) => stateText(a.name))
      .map((a) => ({
        name: a.name,
        prompt: stateText(a.prompt),
        model: stateText(a.model),
      })),
  prompts: (raw) =>
    stateObjects(raw)
      .filter((p) => stateText(p.name))
      .map((p) => ({
        name: p.name,
        description: stateText(p.description),
        prompt: stateText(p.prompt),
      })),
  research: (raw) =>
    stateObjects(raw).map((r) => ({
      title: stateText(r.title),
      body: stateText(r.body),
    })),
};

const stateHistory = (raw) =>
  stateObjects(raw)
    .slice(0, 100)
    .map((h) => ({
      title: stateText(h.title),
      meta: stateText(h.meta),
      body: stateText(h.body),
      cost: stateNumber(h.cost, 0),
    }));

const stateSettings = (raw, defaults, isOld) => {
  const out = { ...defaults };
  for (const [key, base] of Object.entries(defaults)) {
    const value = raw[key];
    if (Object.hasOwn(stateRanges, key))
      out[key] = stateNumber(value, base, stateRanges[key]);
    else if (Object.hasOwn(stateEnums, key))
      out[key] = stateEnums[key].includes(value) ? value : base;
    else if (typeof base === "boolean")
      out[key] = typeof value === "boolean" ? value : base;
  }
  const policy = stateIsObject(raw.toolPolicy) ? raw.toolPolicy : {};
  out.toolPolicy = Object.fromEntries(
    Object.entries(defaults.toolPolicy).map(([key, base]) => [
      key,
      statePolicies.includes(policy[key]) ? policy[key] : base,
    ]),
  );
  // The limit v2 came with is too short for a whole file.
  if (isOld && out.maxTokens === 2048) out.maxTokens = defaults.maxTokens;
  if (isOld && raw.toolPolicy === undefined)
    out.toolPolicy.write = raw.approval === false ? "auto" : "ask";
  return out;
};

// Makes everything that points at a file or an agent point at one that exists.
const stateConsistent = (state) => {
  const exists = (path) => Object.hasOwn(state.files, path);
  return {
    ...state,
    active: exists(state.active)
      ? state.active
      : (Object.keys(state.files)[0] ?? ""),
    pinned: state.pinned.filter(exists),
    openTabs: state.openTabs.filter(exists),
    activeAgent: state.agents.some((a) => a.name === state.activeAgent)
      ? state.activeAgent
      : (state.agents[0]?.name ?? state.activeAgent),
    sessionId: stateSessionId(state.sessionId, state.sessions),
  };
};

export function loadState(raw, defaults) {
  const base = structuredClone(defaults);
  if (raw === null || raw === undefined || raw === "")
    return { state: base, warning: null };
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    saved = undefined;
  }
  if (saved === null) return { state: base, warning: null };
  if (!stateIsObject(saved))
    return {
      state: base,
      warning: "Your saved work could not be read, so a fresh project opened.",
    };

  let state = { ...base };
  const isOld = !(saved.version >= 3);
  for (const [key, value] of Object.entries(base)) {
    if (Object.hasOwn(stateEnums, key)) {
      if (stateEnums[key].includes(saved[key])) state[key] = saved[key];
    } else if (typeof value === "boolean") {
      if (typeof saved[key] === "boolean") state[key] = saved[key];
    } else if (typeof value === "string")
      state[key] = stateText(saved[key], value);
  }
  for (const key of [
    "selectedModel",
    "fallbackModel",
    "autocompleteModel",
    "judgeModel",
  ])
    state[key] ||= base[key];
  if (!/^https?:\/\//i.test(state.ollamaUrl)) state.ollamaUrl = base.ollamaUrl;

  for (const [key, clean] of Object.entries(stateLists))
    if (Array.isArray(saved[key])) state[key] = clean(saved[key]);
  if (!state.agents.length) state.agents = base.agents;
  const models = stateModels(saved.models);
  if (models.length) state.models = models;
  if (isOld) state = stateOldLocals(state, base);
  state.history = stateHistory(saved.history);
  for (const key of ["pinned", "openTabs"])
    state[key] = stateStrings(saved[key]);
  state.ctx = stateMentions(saved.ctx);
  state.settings = stateSettings(
    stateIsObject(saved.settings) ? saved.settings : {},
    base.settings,
    isOld,
  );

  let lost = 0;
  if (stateIsObject(saved.files))
    ({ files: state.files, lost } = statePaths(saved.files, stateIsText));
  if (stateIsObject(saved.undoStack))
    state.undoStack = statePaths(
      saved.undoStack,
      (value) => value === null || stateIsText(value),
    ).files;
  state.sessions = stateSessionsOf(saved);
  state.sessionId = saved.sessionId;
  state.checkpoints = stateCheckpoints(saved.checkpoints);
  return {
    state: stateConsistent(state),
    warning: lost ? stateLostNote(lost) : null,
  };
}

const stateGuardedSettings = [
  "approval",
  "writes",
  "toolPolicy",
  "spendLimit",
  "previewNetwork",
];
const stateGuarded = ["rememberKey", "provider", "ollamaUrl", "models"];
// Text that tells the model what to do, so a file never brings it in unasked.
const stateExtras = ["rules", "agents", "prompts"];

// "X (imported)" and "X (imported 2)" are what addExtras() made of an "X".
const stateBaseName = (name) => name.replace(/ \(imported(?: \d+)?\)$/, "");

/** The entries of `theirs`, cleaned, with content that is not in `mine`. */
const stateNew = (key, theirs, mine) => {
  const textOf = (v) =>
    JSON.stringify(
      typeof v === "string" ? v : { ...v, name: stateBaseName(v.name) },
    );
  const known = new Set(stateLists[key](mine).map(textOf));
  return stateLists[key](theirs).filter((v) => {
    const text = textOf(v);
    return !known.has(text) && known.add(text);
  });
};

/**
 * { state, notes, extras }: the file's project in place of the current one,
 * what was kept instead, and the file's own rules, agents and prompts, for
 * addExtras() when the person wants them.
 */
export function importWorkspace(raw, current) {
  let file;
  try {
    file = JSON.parse(raw);
  } catch {
    throw new Error("This is not a workspace file: it is not valid JSON.");
  }
  if (
    !stateIsObject(file) ||
    !stateIsObject(file.files) ||
    (file.kind !== undefined && file.kind !== "forgepilot-workspace")
  )
    throw new Error("This is not a ForgePilot workspace file.");

  const { files, lost } = statePaths(file.files, stateIsText);
  const notes = lost ? [stateLostNote(lost)] : [];
  const guard = (keys, theirs, mine) => {
    for (const key of keys)
      if (
        theirs[key] !== undefined &&
        JSON.stringify(theirs[key]) !== JSON.stringify(mine[key])
      )
        notes.push(`Kept your own "${key}": the file has a different value.`);
  };
  guard(
    stateGuardedSettings,
    stateIsObject(file.settings) ? file.settings : {},
    current.settings,
  );
  guard(stateGuarded, file, current);

  const state = {
    ...current,
    files,
    active: normalizePath(stateText(file.active)) ?? "",
    pinned: stateStrings(file.pinned),
    openTabs: [],
    // These belong to the files that were just replaced.
    pendingDiff: null,
    undoStack: {},
    ctx: [],
  };
  const extras = {};
  for (const [key, clean] of Object.entries(stateLists))
    if (stateExtras.includes(key))
      extras[key] = stateNew(key, file[key], current[key]);
    else if (Array.isArray(file[key])) state[key] = clean(file[key]);
  extras.rules = extras.rules.filter((rule) => rule.trim());
  const sessions = stateSessionsOf(file);
  if (Array.isArray(file.sessions) || sessions.length) {
    state.sessions = sessions;
    state.sessionId = file.sessionId;
  }
  return { state: stateConsistent(state), notes, extras };
}

/**
 * Adds the extras of a workspace file that are not there yet; nothing is
 * replaced or put to use.
 */
export function addExtras(state, { rules, agents, prompts }) {
  const add = (key, theirs) => {
    const list = [...state[key]];
    const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
    for (const item of stateNew(key, theirs, list)) {
      let { name } = item;
      for (let n = 1; list.some((v) => same(v.name, name)); n++)
        name = `${stateBaseName(item.name)} (imported${n > 1 ? ` ${n}` : ""})`;
      list.push({ ...item, name });
    }
    return list;
  };
  return {
    ...state,
    rules: [...state.rules, ...stateNew("rules", rules, state.rules)],
    agents: add("agents", agents),
    prompts: add("prompts", prompts),
  };
}

// Lists what goes in, so a key or a private address can never slip out.
export function exportWorkspace(state) {
  const out = {
    kind: "forgepilot-workspace",
    version: STATE_VERSION,
    files: state.files,
    active: state.active,
    pinned: state.pinned,
    sessions: stateSessions(state.sessions),
    sessionId: state.sessionId,
  };
  for (const [key, clean] of Object.entries(stateLists))
    out[key] = clean(state[key]);
  return JSON.stringify(out, null, 2);
}

const stateDropImages = (state, isDropped) => ({
  ...state,
  sessions: state.sessions.map((s) =>
    s.id === state.sessionId
      ? s
      : {
          ...s,
          messages: s.messages.map(({ images, ...rest }) => {
            const kept = (images ?? []).filter((image) => !isDropped(image));
            return kept.length ? { ...rest, images: kept } : rest;
          }),
        },
  ),
});

export function persistable(state) {
  const known = Object.keys(defaultState()).filter((key) =>
    Object.hasOwn(state, key),
  );
  const kept = Object.fromEntries(known.map((key) => [key, state[key]]));
  return stateDropImages(
    { ...kept, pendingDiff: null },
    (image) => stateImageUrl(image).length > stateBigImage,
  );
}

// Each level also does what the levels below it do. Files are never touched.
export function shrinkForQuota(state, level) {
  let out = { ...state };
  if (level >= 1) out.checkpoints = trimCheckpoints(state.checkpoints, 1);
  if (level >= 2) out = stateDropImages(out, () => true);
  if (level >= 3) {
    const others = out.sessions
      .filter((s) => s.id !== out.sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const open = out.sessions.length - others.length;
    const keep = new Set(others.slice(0, 5 - open).map((s) => s.id));
    keep.add(out.sessionId);
    out.sessions = out.sessions.filter((s) => keep.has(s.id));
  }
  if (level >= 4) out.research = [];
  return out;
}
