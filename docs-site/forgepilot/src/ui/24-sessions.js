/* The home screen, the list of chats, and sharing one. */
function newChat() {
  state = newSession(state);
  save();
  chatStick = true;
  render("chat", "side");
  openAssistant(true);
  chatBox.focus();
}
function openChat(id) {
  state = switchSession(state, id);
  save();
  render("chat", "side");
  openAssistant(true);
}
/** Add a chat that already has messages, and open it unless told not to. */
function chatAddSession({ title, messages, cost = 0 }, open = true) {
  const before = state.sessionId;
  state = newSession({ ...state, sessionId: null });
  const id = state.sessionId;
  state = {
    ...state,
    sessionId: open ? id : before,
    sessions: state.sessions.map((session) =>
      session.id === id ? { ...session, title, messages, cost } : session,
    ),
  };
  save();
  render("chat", "side");
}

/* ---------- what can be done with a chat ---------- */
async function chatRename(id) {
  const title = await askText("Name of this chat", {
    value: chatSession(id)?.title,
    label: "Rename",
  });
  if (!title) return;
  state = renameSession(state, id, title);
  save();
  render("chat");
}
let chatRemoved = null; // the chat deleted last, for Undo
function chatDelete(id) {
  const session = chatSession(id);
  if (!session) return;
  const removed = { session, isOpen: state.sessionId === id };
  chatRemoved = removed;
  if (chatLive?.sessionId === id) stopTask();
  state = deleteSession(state, id);
  save();
  render("chat", "side");
  toast(`Deleted "${session.title}".`, {
    action: "Undo",
    run: () => {
      if (chatSession(id)) return;
      state = {
        ...state,
        sessions: [...state.sessions, removed.session],
        sessionId: removed.isOpen ? id : state.sessionId,
      };
      save();
      render("chat", "side");
    },
  });
}
function chatMore(id, isOpen = false) {
  const items = [
    { icon: "edit", label: "Rename", run: () => chatRename(id) },
    { icon: "share", label: "Share", run: () => shareChat(id) },
    { icon: "trash", label: "Delete", danger: true, run: () => chatDelete(id) },
  ];
  if (isOpen)
    items.splice(2, 0, {
      icon: "insert",
      label: "Shorten",
      detail: "Go on in a new chat with a summary",
      run: chatShorten,
    });
  openSheet(items, chatSession(id).title);
}
on("#assistantNew", "click", newChat);
on("#assistantMore", "click", () => {
  if (state.sessionId) chatMore(state.sessionId, true);
  else toast("Nothing in this chat yet.");
});

function chatSaveFile(file) {
  const url = URL.createObjectURL(file);
  const link = make("a", { href: url, download: file.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast(`Saved ${file.name}`);
}
/** Share a chat (the open one when no id is given) as a Markdown file. */
async function shareChat(id = state.sessionId) {
  const session = chatSession(id);
  if (!session || !chatVisible(session).length) {
    toast("Nothing to share yet.");
    return;
  }
  const name = session.title.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60);
  const file = new File(
    [sessionMarkdown(session)],
    `${name.replace(/^-|-$/g, "") || "chat"}.md`,
    { type: "text/markdown" },
  );
  if (navigator.canShare?.({ files: [file] }))
    try {
      await navigator.share({ files: [file], title: session.title });
      return;
    } catch (error) {
      if (isAbort(error)) return; // the person closed the share sheet
    }
  chatSaveFile(file);
}

/* ---------- the list ---------- */
let chatListed = "";
let chatListLimit = 30;
function chatSessionRow(session, snippet) {
  const { id, title, updatedAt, cost } = session;
  const when = new Date(updatedAt);
  const isToday = when.toDateString() === new Date().toDateString();
  const time = isToday
    ? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : when.toLocaleDateString([], { month: "short", day: "numeric" });
  const isOpen = id === state.sessionId;
  return make(
    "div",
    { class: `chat-session${isOpen ? " active" : ""}` },
    make(
      "button",
      {
        type: "button",
        class: "chat-session-open",
        "aria-current": isOpen && "true",
        onclick: () => openChat(id),
      },
      make("b", { text: title }),
      snippet && make("small", { text: snippet }),
      make("small", { text: cost ? `${time}, ${money(cost)}` : time }),
    ),
    make(
      "button",
      {
        type: "button",
        class: "chat-icon",
        "aria-label": `More for ${title}`,
        "aria-haspopup": "dialog",
        onclick: () => chatMore(id),
      },
      icon("more"),
    ),
  );
}
function chatDrawSessions() {
  const query = $("#chatSearch").value.trim();
  const day = new Date().toDateString();
  const hits = searchSessions(state, query)
    .map((hit) => ({ ...hit, session: chatSession(hit.id) }))
    .filter(({ session }) => session.messages.length);
  // The list is drawn again only when something in it is different.
  const listed = JSON.stringify([
    ...[query, day, chatListLimit, state.sessionId],
    ...hits.map(({ id, title, updatedAt, session }) => [
      ...[id, title, updatedAt, session.cost],
    ]),
  ]);
  if (listed === chatListed) return;
  chatListed = listed;
  const box = $("#chatSessions");
  if (!hits.length) {
    box.replaceChildren(
      make("p", {
        class: "muted",
        text: query
          ? "No chat has these words."
          : "Your chats show up here after the first message.",
      }),
    );
    return;
  }
  const shown = hits.slice(0, chatListLimit);
  const isToday = ({ updatedAt }) => new Date(updatedAt).toDateString() === day;
  const group = (title, list) =>
    list.length
      ? [
          make("h3", { text: title }),
          ...list.map(({ session, snippet }) =>
            chatSessionRow(session, query && snippet),
          ),
        ]
      : [];
  box.replaceChildren(
    ...group("Today", shown.filter(isToday)),
    ...group(
      "Earlier",
      shown.filter((hit) => !isToday(hit)),
    ),
  );
  if (hits.length > shown.length)
    box.append(
      make("button", {
        type: "button",
        class: "ghost",
        text: "Show more",
        onclick: () => {
          chatListLimit += 30;
          chatDrawSessions();
        },
      }),
    );
}
on("#chatSearch", "input", () => {
  chatListLimit = 30;
  chatDrawSessions();
});

/* ---------- the home screen ---------- */
let chatSuggestion = null;
function chatDrawSuggestion() {
  const text = $("#mainPrompt").value.trim();
  // An agent with its own model uses that one, whatever is chosen here.
  chatSuggestion = text && !activeAgent()?.model ? suggestModel(text) : null;
  $("#chatSuggest").classList.toggle("hidden", !chatSuggestion);
  if (!chatSuggestion) return;
  const { id, reason } = chatSuggestion;
  const isLocal = id.startsWith("local/");
  $("#autoAnalysis").textContent =
    `Suggested model: ${modelInfo(id)?.name || id}. ${reason}`;
  $("#useSuggested").textContent =
    !isLocal && state.provider === "ollama" ? "Use it in the cloud" : "Use it";
}
on("#useSuggested", "click", () => {
  if (!chatSuggestion) return;
  const { id } = chatSuggestion;
  state = id.startsWith("local/")
    ? { ...state, provider: "ollama", localModel: id.slice(6) }
    : { ...state, provider: "openrouter", selectedModel: id };
  save();
  render();
  chatDrawSuggestion();
  toast(`Now using ${modelInfo(id)?.name || id}.`);
});
let chatSuggestTimer = 0;
function chatSuggestSoon() {
  clearTimeout(chatSuggestTimer);
  chatSuggestTimer = setTimeout(chatDrawSuggestion, 300);
}
for (const button of $$("#chatView [data-mode]"))
  on(button, "click", () => {
    chatSetMode(button.dataset.mode);
    buzz();
  });
for (const radio of $$("#chatView input[name=provider]"))
  on(radio, "change", () => {
    state = { ...state, provider: radio.value };
    save();
    render();
  });

const chatQuick = {
  newchat: newChat,
  html: () =>
    sendPrompt(
      "Make a complete, polished HTML app or game in a single file. It must work well on a phone: touch controls and room for the safe areas. Put the whole file in one code block named index.html.",
      { mode: "chat", items: [], images: [] },
    ),
  agent: () => {
    chatSetMode("agent");
    openAssistant(true);
    chatBox.focus();
  },
  arena: () => switchView("arena"),
  import: () => openImport(),
  preview: () => {
    switchView("workspace");
    openPreview();
  },
  share: () => shareChat(),
  rules: () => switchView("docs"),
};
for (const button of $$("[data-quick]"))
  on(button, "click", () => chatQuick[button.dataset.quick]());

function chatDrawHome() {
  for (const button of $$("#chatView [data-mode]")) {
    const isOn = button.dataset.mode === state.mode;
    button.classList.toggle("active", isOn);
    button.setAttribute("aria-pressed", String(isOn));
  }
  for (const radio of $$("#chatView input[name=provider]")) {
    radio.checked = radio.value === state.provider;
    radio.closest(".chip").classList.toggle("active", radio.checked);
  }
  chatDrawSessions();
}
renderers.chat = () => {
  chatDrawMessages();
  chatDrawComposer();
  chatDrawHome();
};
