// Chats and file checkpoints. Pure functions: each returns a new state object.
// `at`, `createdAt`, `updatedAt` and `now` are milliseconds since 1970.

const sessionsUntitled = "New chat";
const sessionsMaxMessages = 200;
const sessionsMaxCheckpoints = 20;
const sessionsDay = 86400000;

const sessionsByNewest = (list) =>
  [...list].sort((a, b) => b.updatedAt - a.updatedAt);

const sessionsUpdate = (state, id, change) => ({
  ...state,
  sessions: state.sessions.map((s) => (s.id === id ? change(s) : s)),
});

export function newSessionId() {
  const random = Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${random}`;
}

export function titleFrom(text) {
  for (const raw of String(text ?? "").split(/[\r\n]+/)) {
    const line = raw
      .slice(0, 400)
      .replace(/^\s*(?:`{3,}|~{3,}).*$/, "")
      .replace(/^\s*(?:(?:[-*_]\s*){3,})$/, "")
      .replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*{1,3}|~~|`+)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/(?<!\w)(_{1,3})(?=\S)(.+?)(?<=\S)\1(?!\w)/g, "$2")
      .replace(/\s+/g, " ")
      .trim();
    if (!line) continue;
    const chars = [...line];
    if (chars.length <= 48) return line;
    const cut = chars.slice(0, 47).join("");
    const space = chars[47] === " " ? cut.length : cut.lastIndexOf(" ");
    return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
  }
  return sessionsUntitled;
}

export function currentSession(state) {
  return state.sessions.find((s) => s.id === state.sessionId) ?? null;
}

export function newSession(state, { now = Date.now(), id } = {}) {
  if (currentSession(state)?.messages.length === 0) return state;
  const session = {
    id: id ?? newSessionId(),
    title: sessionsUntitled,
    createdAt: now,
    updatedAt: now,
    mode: state.mode,
    messages: [],
    cost: 0,
  };
  return {
    ...state,
    sessions: [session, ...state.sessions],
    sessionId: session.id,
  };
}

export function appendMessage(state, message) {
  const at = message.at ?? Date.now();
  const open = currentSession(state) ? state : newSession(state, { now: at });
  return sessionsUpdate(open, open.sessionId, (s) => {
    const unnamed =
      s.title === sessionsUntitled &&
      message.role === "user" &&
      !s.messages.some((m) => m.role === "user");
    return {
      ...s,
      title: unnamed ? titleFrom(message.content) : s.title,
      updatedAt: at,
      messages: [...s.messages, { ...message, at }].slice(-sessionsMaxMessages),
      cost: s.cost + (message.cost || 0),
    };
  });
}

// The cost of a session is money already spent (the spend limit reads it), so
// replacing or cutting messages never lowers it.
export function replaceLastMessage(state, message) {
  const last = currentSession(state)?.messages.at(-1);
  if (!last) return appendMessage(state, message);
  const next = { ...message, at: message.at ?? last.at };
  return sessionsUpdate(state, state.sessionId, (s) => ({
    ...s,
    updatedAt: Math.max(s.updatedAt, next.at),
    messages: [...s.messages.slice(0, -1), next],
    cost: s.cost + Math.max(0, (next.cost || 0) - (last.cost || 0)),
  }));
}

export function truncateFrom(state, index) {
  if (!Number.isInteger(index) || index < 0) return state;
  return sessionsUpdate(state, state.sessionId, (s) => ({
    ...s,
    messages: s.messages.slice(0, index),
  }));
}

export function renameSession(state, id, title) {
  const clean = String(title ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  if (!clean) return state;
  return sessionsUpdate(state, id, (s) => ({ ...s, title: clean }));
}

export function deleteSession(state, id) {
  const sessions = state.sessions.filter((s) => s.id !== id);
  const sessionId =
    state.sessionId === id
      ? (sessionsByNewest(sessions)[0]?.id ?? null)
      : state.sessionId;
  return { ...state, sessions, sessionId };
}

export function switchSession(state, id) {
  return state.sessions.some((s) => s.id === id)
    ? { ...state, sessionId: id }
    : state;
}

export function searchSessions(state, query) {
  const wanted = String(query ?? "")
    .trim()
    .toLowerCase();
  const hits = [];
  for (const s of sessionsByNewest(state.sessions)) {
    const texts = modelMessages(s).map((m) => m.content);
    const found = texts.find((t) => t.toLowerCase().includes(wanted));
    if (found === undefined && !s.title.toLowerCase().includes(wanted))
      continue;
    const text = found ?? texts[0] ?? "";
    const at = found ? found.toLowerCase().indexOf(wanted) : 0;
    const from = Math.max(0, at - 40);
    const body = text
      .slice(from, from + 140)
      .replace(/\s+/g, " ")
      .trim();
    const snippet = `${from ? "…" : ""}${body}${text.length > from + 140 ? "…" : ""}`;
    hits.push({ id: s.id, title: s.title, snippet, updatedAt: s.updatedAt });
  }
  return hits;
}

export function sessionMarkdown(session) {
  const parts = [`# ${session.title}`];
  for (const m of session.messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    if (!m.content && !m.images?.length) continue;
    const model = m.model ? ` (${m.model})` : "";
    parts.push(m.role === "user" ? "## You" : `## Assistant${model}`);
    if (m.ctx?.length) parts.push(`Attached: ${m.ctx.join(", ")}`);
    if (m.images?.length) parts.push(`Images: ${m.images.length}`);
    if (m.content) parts.push(m.content);
  }
  return `${parts.join("\n\n")}\n`;
}

export function modelMessages(session) {
  return session.messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
    .map(({ role, content }) => ({ role, content }));
}

// The open chat is always kept.
export function pruneSessions(state, retention, now = Date.now()) {
  const keep = {
    session: () => false,
    "30 days": (s) => now - s.updatedAt <= 30 * sessionsDay,
  };
  if (!Object.hasOwn(keep, retention)) return state;
  return {
    ...state,
    sessions: state.sessions.filter(
      (s) => s.id === state.sessionId || keep[retention](s),
    ),
  };
}

// Checkpoints are stored oldest first as { id, label, at, set, removed }: `set`
// holds the files that changed since the checkpoint before it (all files for
// the first), `removed` the paths that went away. Objects keyed by paths are
// built with Object.fromEntries, which treats "__proto__" as a plain name.
const checkpointApply = (files, { set, removed }) => {
  const gone = new Set(removed);
  return Object.fromEntries(
    [...Object.entries(files), ...Object.entries(set)].filter(
      ([path]) => !gone.has(path),
    ),
  );
};

const checkpointDiff = (from, to) => ({
  set: Object.fromEntries(
    Object.entries(to).filter(
      ([path, text]) => !Object.hasOwn(from, path) || from[path] !== text,
    ),
  ),
  removed: Object.keys(from).filter((path) => !Object.hasOwn(to, path)),
});

export function trimCheckpoints(checkpoints, max = sessionsMaxCheckpoints) {
  const extra = checkpoints.length - max;
  if (extra <= 0) return checkpoints;
  const set = checkpoints.slice(0, extra + 1).reduce(checkpointApply, {});
  const first = { ...checkpoints[extra], set, removed: [] };
  return [first, ...checkpoints.slice(extra + 1)];
}

export function addCheckpoint(
  state,
  { label = "", files = state.files, now = Date.now(), id = newSessionId() },
) {
  const newest = state.checkpoints.reduce(checkpointApply, {});
  const diff = checkpointDiff(newest, files);
  const changed = diff.removed.length || Object.keys(diff.set).length;
  if (state.checkpoints.length && !changed) return state;
  return {
    ...state,
    checkpoints: trimCheckpoints([
      ...state.checkpoints,
      { id, label, at: now, ...diff },
    ]),
  };
}

export function checkpointFiles(state, id) {
  const index = state.checkpoints.findIndex((c) => c.id === id);
  if (index < 0) return null;
  return state.checkpoints.slice(0, index + 1).reduce(checkpointApply, {});
}

export function restoreCheckpoint(state, id, { now, newId } = {}) {
  const files = checkpointFiles(state, id);
  if (!files) return state;
  const saved = addCheckpoint(state, {
    label: "Before restore",
    now,
    id: newId,
  });
  const exists = (path) => Object.hasOwn(files, path);
  return {
    ...saved,
    files,
    active: exists(state.active) ? state.active : (Object.keys(files)[0] ?? ""),
    openTabs: state.openTabs.filter(exists),
    pendingDiff: null,
    undoStack: {},
  };
}

// What happened to the files since the checkpoint was made.
export function checkpointChanges(state, id) {
  const then = checkpointFiles(state, id);
  if (!then) return [];
  const { set, removed } = checkpointDiff(then, state.files);
  return [
    ...Object.keys(set).map((path) => ({
      path,
      status: Object.hasOwn(then, path) ? "modified" : "added",
    })),
    ...removed.map((path) => ({ path, status: "deleted" })),
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
}
