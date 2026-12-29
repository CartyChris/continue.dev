/* The conversation: messages, the reply that is being written, notices, and the
   panel they are in. */
const chatWide = matchMedia("(min-width: 1100px)");
const chatPhone = matchMedia("(max-width: 760px)");
// Saved chats can come from someone else's file, so a field can be anything.
const chatText = (value) => (typeof value === "string" ? value : "");
const chatSession = (id) =>
  state.sessions.find((session) => session.id === id) ?? null;

/** Change one chat, open or not. A chat that is gone stays gone. */
function chatChange(id, change) {
  if (chatSession(id)) {
    const open = state.sessionId;
    state = { ...change({ ...state, sessionId: id }), sessionId: open };
    save();
  } else if (chatRemoved?.session.id === id) {
    // Deleted a moment ago: Undo brings it back with its answer.
    const alone = { ...state, sessions: [chatRemoved.session], sessionId: id };
    chatRemoved.session = change(alone).sessions[0];
  }
}

/** Change the messages of one chat, and add what they cost. */
function chatMessages(id, change, { cost = 0, at } = {}) {
  chatChange(id, (all) => ({
    ...all,
    sessions: all.sessions.map((session) =>
      session.id === id
        ? {
            ...session,
            messages: change(session.messages),
            cost: session.cost + cost,
            updatedAt: at ?? session.updatedAt,
          }
        : session,
    ),
  }));
}

/* ---------- the panel ---------- */
function openAssistant(open = true) {
  const panel = $("#assistantPanel");
  if (!open && panel.contains(document.activeElement)) {
    document.activeElement.blur();
    $("#toggleAssistant")?.focus();
  }
  panel.classList.toggle("collapsed", !open);
  panel.toggleAttribute("inert", !open);
  $("#appRoot").classList.toggle("assistant-closed", !open);
  $("#toggleAssistant")?.setAttribute("aria-expanded", String(open));
  if (chatWide.matches)
    localSet("forgepilot-assistant", open ? "open" : "closed");
  if (!open) return chatTall(false);
  chatGrow($("#prompt"));
  return chatFollow();
}
/** On phones the panel is a sheet with two heights. */
function chatTall(tall) {
  $("#assistantPanel").classList.toggle("tall", tall);
  $("#assistantHandle").setAttribute(
    "aria-label",
    tall ? "Make the chat smaller" : "Make the chat taller",
  );
  chatFollow();
}
on("#assistantHandle", "click", () =>
  chatTall(!$("#assistantPanel").classList.contains("tall")),
);
on("#closeAssistant", "click", () => openAssistant(false));
{
  const panel = $("#assistantPanel");
  const passive = { passive: true };
  let start = null;
  let moved = 0;
  const reset = () => {
    start = null;
    moved = 0;
    panel.style.transform = panel.style.transition = "";
  };
  const begin = (event) => {
    const button = event.target.closest("button");
    const free = !button || button.id === "assistantHandle";
    if (!chatPhone.matches || event.touches.length !== 1 || !free) return;
    start = event.touches[0].clientY;
  };
  const drag = (event) => {
    if (start === null) return;
    moved = event.touches[0].clientY - start;
    panel.style.transition = "none";
    panel.style.transform = `translateY(${Math.max(0, moved)}px)`;
  };
  const drop = () => {
    const far = moved;
    reset();
    if (far < -50) chatTall(true);
    else if (far > 50 && far < 240 && panel.classList.contains("tall"))
      chatTall(false);
    else if (far > 50) openAssistant(false);
  };
  on("#assistantHead", "touchstart", begin, passive);
  on("#assistantHead", "touchmove", drag, passive);
  on("#assistantHead", "touchend", drop, passive);
  on("#assistantHead", "touchcancel", reset, passive);
}

/* ---------- staying at the newest line, unless the person scrolled up ---------- */
let chatStick = true;
function chatFollow() {
  const box = $("#messages");
  if (chatStick) box.scrollTop = box.scrollHeight;
  $("#latestBtn").classList.toggle("hidden", chatStick);
}
on("#messages", "scroll", () => {
  const box = $("#messages");
  chatStick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  $("#latestBtn").classList.toggle("hidden", chatStick);
});
on("#latestBtn", "click", () => {
  chatStick = true;
  chatFollow();
});
// The phone keyboard and the growing message box take room from the messages.
if (typeof ResizeObserver !== "undefined")
  new ResizeObserver(chatFollow).observe($("#messages"));

/* ---------- pieces of a message ---------- */
/** Make `nodes` the children of `box`, leaving the ones already there alone. */
function chatPlace(box, nodes) {
  const wanted = new Set(nodes);
  for (const child of [...box.children]) if (!wanted.has(child)) child.remove();
  let at = box.firstElementChild;
  for (const node of nodes)
    if (node === at) at = at.nextElementSibling;
    else box.insertBefore(node, at);
}
/** Draw Markdown again, but only from the first block that is different. */
function chatMarkdown(box, text, live) {
  const next = document.createElement("div");
  next.innerHTML = renderMarkdown(text, {
    actions: true,
    live,
    highlight: highlightCode,
  });
  const old = [...box.childNodes];
  const fresh = [...next.childNodes];
  let same = 0;
  while (
    same < Math.min(old.length, fresh.length) &&
    old[same].nodeType === 1 &&
    old[same].outerHTML === fresh[same].outerHTML
  )
    same += 1;
  for (const node of old.slice(same)) node.remove();
  box.append(...fresh.slice(same));
}

// What happened besides the text is kept in the message's `tools`: a step of
// the agent, a note, or the mark of an answer that was cut short.
const chatStepWords = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  denied: "Not allowed",
  stopped: "Stopped",
};
const chatIsStep = (step) => Object.hasOwn(chatStepWords, step.state);
const chatStepNodes = new WeakMap();
function chatStepNode(step) {
  if (chatStepNodes.has(step)) return chatStepNodes.get(step);
  const title = chatText(step.title) || chatText(step.name) || "Step";
  const detail = chatText(step.detail);
  let node;
  if (!chatIsStep(step)) node = make("p", { class: "chat-note", text: title });
  else {
    const line = [
      make("span", { class: "chat-dot", "aria-hidden": "true" }),
      make("span", { class: "chat-step-title", text: title }),
      make("small", { text: chatStepWords[step.state] }),
    ];
    const props = { class: `chat-step ${step.state}` };
    node = detail
      ? make(
          "details",
          props,
          make("summary", {}, ...line),
          make("pre", { text: detail }),
        )
      : make("div", props, ...line);
  }
  chatStepNodes.set(step, node);
  return node;
}

/** The node of an answer, and draw() to fill it, as often as needed. */
function chatAnswerView() {
  const thought = make("div", { class: "chat-thought" });
  const think = make(
    "details",
    { class: "chat-think hidden" },
    make("summary", { text: "Thinking" }),
    thought,
  );
  const steps = make("div", { class: "chat-steps" });
  const body = make("div", { class: "md" });
  const notes = make("div", { class: "chat-notes" });
  const node = make(
    "article",
    { class: "msg ai", "aria-label": "Answer" },
    think,
    steps,
    body,
    notes,
  );
  const draw = ({ content, reasoning, tools }, waiting = false) => {
    const words = chatText(reasoning);
    think.classList.toggle("hidden", !words);
    if (thought.textContent !== words) thought.textContent = words;
    const list = tools || [];
    chatPlace(steps, list.filter(chatIsStep).map(chatStepNode));
    chatPlace(
      notes,
      list.filter((step) => !chatIsStep(step)).map(chatStepNode),
    );
    if (content || !waiting) chatMarkdown(body, content, waiting);
    else
      body.replaceChildren(
        make(
          "span",
          { class: "thinking", "aria-hidden": "true" },
          make("i"),
          make("i"),
          make("i"),
        ),
      );
  };
  return { node, think, draw };
}

const chatNodes = new WeakMap(); // message -> node
const chatNodeMessages = new WeakMap(); // node -> message
function chatMessageNode(message) {
  if (chatNodes.has(message)) return chatNodes.get(message);
  const mine = message.role === "user";
  let node;
  if (mine) {
    node = make("article", { class: "msg user", "aria-label": "You" });
    if (message.ctx?.length)
      node.append(
        make(
          "div",
          { class: "msg-ctx" },
          ...message.ctx.map((token) =>
            make("span", { class: "badge", text: chatTokenLabel(token) }),
          ),
        ),
      );
    if (message.images?.length)
      node.append(
        make(
          "div",
          { class: "chat-thumbs" },
          ...message.images.map((image) =>
            make("img", { src: image.url ?? image, alt: "Attached picture" }),
          ),
        ),
      );
    // Shown as typed: pasted code must not turn into formatting.
    node.append(make("div", { class: "chat-typed", text: message.content }));
  } else {
    const view = chatAnswerView();
    view.draw(message);
    node = view.node;
  }
  const act = (name, picture, label) =>
    make(
      "button",
      { type: "button", "data-chat-act": name },
      icon(picture),
      label,
    );
  const about = [
    chatText(message.model),
    message.cost ? money(message.cost) : "",
  ];
  node.append(
    make(
      "div",
      { class: "chat-row" },
      act("copy", "copy", "Copy"),
      mine && act("edit", "edit", "Edit"),
      act("retry", "refresh", "Try again"),
      act("branch", "branch", "Branch"),
      make("small", { text: about.filter(Boolean).join(", ") }),
    ),
  );
  chatNodes.set(message, node);
  chatNodeMessages.set(node, message);
  return node;
}

/* ---------- notices: shown, never sent, gone after a reload ---------- */
const chatNotices = new Map(); // chat id -> [{ after, node, attempt }]
/** What is drawn as a message; one that is being written is drawn by itself. */
const chatVisible = (session) =>
  (session?.messages || []).filter(
    ({ role, live }) => !live && (role === "user" || role === "assistant"),
  );
/**
 * `after`: the message it goes under, else the newest. `attempt`: it is about an
 * answer, and goes away when that is asked for again.
 */
function chatNotice(
  id,
  text,
  { buttons = [], error = false, attempt = error, after } = {},
) {
  const node = make(
    "div",
    {
      class: `chat-notice${error ? " chat-error" : ""}`,
      role: error ? "alert" : "status",
    },
    make("p", { text }),
  );
  if (buttons.length)
    node.append(
      make(
        "div",
        { class: "row" },
        ...buttons.map(({ label, run }) =>
          make("button", {
            type: "button",
            class: "secondary",
            text: label,
            onclick: () => run(),
          }),
        ),
      ),
    );
  const place = after ?? chatVisible(chatSession(id)).at(-1) ?? null;
  const list = [
    ...(chatNotices.get(id) || []),
    { after: place, node, attempt },
  ];
  chatNotices.set(id, list.slice(-20));
  render("chat");
}
let chatRunning = null; // the chat whose message is being answered
/**
 * Say something in the chat: the one that is being answered, else the open one.
 * It is never sent to a model.
 */
function addNotice(text, { action, run } = {}) {
  const buttons = action ? [{ label: action, run }] : [];
  chatNotice(chatRunning ?? state.sessionId, text, { buttons });
}

function chatForgetAttempt(id) {
  const list = chatNotices.get(id) || [];
  chatNotices.set(
    id,
    list.filter((notice) => !notice.attempt),
  );
}

/* ---------- answers that did not make it ----------
   While an answer is written, a copy of it is in the chat, marked `live`, with
   the messages it is to replace as `earlier`. After a reload it is no longer
   live, but says "Interrupted" (see stateMessages). */
/**
 * Put the `earlier` messages of `message` back in its place. When it answered a
 * changed message, that one makes room too. Answers what a notice can offer:
 * retry() asks once more, keep() takes `part`, what had arrived, after all.
 */
function chatGiveBack(id, message, part) {
  const { earlier } = message;
  let sent = null;
  chatMessages(id, (all) => {
    const at = all.indexOf(message);
    if (earlier[0].role === "user") sent = all[at - 1] ?? null;
    return all.toSpliced(sent ? at - 1 : at, sent ? 2 : 1, ...earlier);
  });
  const keep = () => {
    chatMessages(id, (all) => {
      const at = all.indexOf(earlier[0]);
      return at < 0 ? all : all.toSpliced(at, earlier.length, part);
    });
    chatForgetAttempt(id);
    const move = (notice) =>
      notice.after === earlier.at(-1) ? { ...notice, after: part } : notice;
    chatNotices.set(id, chatNotices.get(id).map(move));
    render("chat", "side");
  };
  return {
    retry: sent
      ? (options) => chatResend(sent, earlier[0], options)
      : chatRetry,
    keep: part && keep,
  };
}
const chatKeepButton = (keep) =>
  keep ? [{ label: "Keep this instead", run: keep }] : [];
/** The start of an answer that made way, so that "this" means something. */
function chatQuote({ content }) {
  const text = content.trim().replace(/\s+/g, " ");
  if (!text) return "";
  return `\nWhat had arrived: "${text.slice(0, 120)}${text.length > 120 ? "…" : ""}"`;
}
/** After a reload: say what was interrupted, and give back what it replaced. */
function chatRecover() {
  for (const { id, messages } of state.sessions)
    for (const message of messages) {
      const { earlier, ...part } = message;
      let after = message;
      if (earlier) {
        const hasPart = part.content || part.tools?.some(chatIsStep);
        if (earlier[0].role === "user" && hasPart) {
          after = part;
          chatMessages(id, (all) => all.with(all.indexOf(message), part));
        } else {
          after = earlier.at(-1);
          const isEdit = earlier[0].role === "user";
          const { retry, keep } = chatGiveBack(id, message, hasPart && part);
          chatNotice(
            id,
            isEdit
              ? "Your changed message was interrupted before an answer came, so the messages you had are back."
              : `The new answer was interrupted, so the earlier one is back.${chatQuote(part)}`,
            {
              after,
              attempt: true,
              buttons: [
                { label: "Try again", run: () => retry() },
                ...chatKeepButton(keep),
              ],
            },
          );
        }
      }
      if (message.run && changesLeft(message.run).length)
        agentUiTellChanges(id, message.run, after);
    }
}
when("boot", chatRecover);
// The page can be closed for good from here on.
const chatKeepLive = () => {
  if (!chatLive) return;
  chatLive.keep();
  save(true);
};
on(document, "visibilitychange", () => {
  if (document.visibilityState === "hidden") chatKeepLive();
});
on(window, "pagehide", chatKeepLive);

/* ---------- the reply that is being written ---------- */
let chatLive = null;
const chatSay = (text) => {
  $("#chatStatus").textContent = text;
};
/**
 * Show a reply while it arrives. It belongs to the chat that is open now (or
 * `chat`, an id), and is saved there by finish() or fail(), wherever the person
 * is by then.
 * `previous`: messages this reply replaces; they come back if it fails or is
 * stopped. When they start with a message of the person, which was changed,
 * they come back only if nothing arrived.
 */
function startReply({ model = "", previous = [], chat } = {}) {
  chatLive?.finish({ stopped: true });
  if (!chat && !currentSession(state)) state = newSession(state);
  const sessionId = chat ?? state.sessionId;
  const view = chatAnswerView();
  let text = "";
  let reasoning = "";
  let tools = [];
  let ran = null; // what an agent changed, for Undo after a reload
  let done = false;
  let waiting = false;
  let slow = 0;
  let keeping = 0;

  const made = (content, steps, { cost, model: used = model } = {}) => {
    const message = { role: "assistant", content, at: Date.now() };
    if (used) message.model = used;
    if (cost) message.cost = cost;
    if (reasoning) message.reasoning = reasoning;
    if (steps.length) message.tools = steps;
    return message;
  };
  const isLive = ({ live }) => live;
  /** Put `messages` in the place of the copy that is being written. */
  const put = (messages, more) =>
    chatMessages(
      sessionId,
      (all) => {
        const at = all.findIndex(isLive);
        const next =
          at < 0 ? [...all, ...messages] : all.toSpliced(at, 1, ...messages);
        return next.slice(-200);
      },
      more,
    );
  const keep = () => {
    clearTimeout(keeping);
    keeping = 0;
    if (done) return;
    const copy = { ...made(text, tools), live: true };
    if (previous.length) copy.earlier = previous;
    if (ran) copy.run = ran;
    put([copy]);
  };

  const draw = () => {
    const started = performance.now();
    view.draw({ content: text, reasoning, tools }, true);
    chatFollow();
    slow = performance.now() - started;
  };
  // Once a frame, and less often when a long answer takes long to draw.
  const drawSoon = () => {
    if (waiting || done) return;
    waiting = true;
    const run = () => {
      waiting = false;
      if (!done && view.node.isConnected) draw();
    };
    if (slow > 10) setTimeout(run, slow * 4);
    else requestAnimationFrame(run);
  };
  const touched = () => {
    keeping ||= setTimeout(keep, 2000);
    drawSoon();
  };
  const close = () => {
    done = true;
    clearTimeout(keeping);
    if (chatLive === reply) chatLive = null;
  };
  /** `mark`: why the answer is not whole. Answers what a notice can offer. */
  const settle = (content, extra, mark) => {
    close();
    const steps = [
      ...tools.map((step) =>
        step.state === "running" ? { ...step, state: "stopped" } : step,
      ),
      ...(mark ? [{ state: "note", title: mark }] : []),
    ];
    const isEmpty = !content && !tools.length;
    const message = made(content, steps, extra);
    const all = (
      chatSession(sessionId) ??
      (chatRemoved?.session.id === sessionId ? chatRemoved.session : null)
    )?.messages;
    const copy = all?.find(isLive);
    const isEdit = copy?.earlier?.[0].role === "user";
    const more = { cost: extra.counted ? 0 : extra.cost, at: message.at };
    let offer = { retry: chatRetry, keep: null, isBack: false };
    if (copy?.earlier && (isEmpty || (mark && !isEdit))) {
      offer = chatGiveBack(sessionId, copy, isEmpty ? null : message);
      Object.assign(offer, { isBack: true, isEdit, message });
      chatMessages(sessionId, (messages) => messages, more);
    } else put(isEmpty && !extra.stopped ? [] : [message], more);
    if (view.think.open)
      chatMessageNode(message).querySelector(".chat-think").open = true;
    render("chat", "side");
    const session = chatSession(sessionId);
    if (session && state.sessionId !== sessionId)
      toast(`"${session.title}" has news.`, {
        action: "Open",
        run: () => openChat(sessionId),
      });
    return offer;
  };

  /** Use the caller's list of steps, but keep the notes. */
  const take = (list) => {
    if (!list) return;
    const notes = tools.filter((step) => !chatIsStep(step));
    tools = [
      ...list.map((step) => ({ ...step, state: step.state || "done" })),
      ...notes,
    ];
  };

  const reply = {
    sessionId,
    previous,
    node: view.node,
    draw,
    keep,
    text(delta) {
      if (done || !delta) return;
      text += delta;
      touched();
    },
    reasoning(delta) {
      if (done || !delta) return;
      reasoning += delta;
      touched();
    },
    /** The files an agent changed so far: saved at once, with those files. */
    changed(run) {
      ran = run;
      keep();
    },
    tool({ id, title, state: progress = "running", detail }) {
      if (done) return;
      const at = tools.findIndex((step) => step.id === id);
      const old = tools[at];
      const long = detail === undefined ? old?.detail : String(detail);
      const step = { id, title: title ?? old?.title ?? "", state: progress };
      if (long)
        step.detail = long.length > 4000 ? `${long.slice(0, 4000)}…` : long;
      if (old && chatStepNode(old).open) chatStepNode(step).open = true;
      tools = old ? tools.with(at, step) : [...tools, step];
      touched();
    },
    note(words) {
      if (done) return;
      tools = [...tools, { state: "note", title: String(words) }];
      touched();
    },
    /** `counted`: callModel has already added the cost to the chat. */
    finish({
      text: final,
      cost,
      counted,
      model: used,
      stopped,
      tools: list,
    } = {}) {
      if (done) return;
      take(list);
      const extra = { cost, counted, model: used || model, stopped };
      const { isBack, isEdit, retry, keep, message } = settle(
        final || text,
        extra,
        stopped && "Stopped",
      );
      chatSay(stopped ? "Stopped" : "The answer is ready");
      if (!stopped || !isBack || (!isEdit && !keep)) return;
      chatNotice(
        sessionId,
        isEdit
          ? "Stopped before an answer came, so the messages you had are back."
          : `The new answer was stopped, so the earlier one is back.${chatQuote(message)}`,
        {
          attempt: true,
          buttons: isEdit
            ? [{ label: "Try again", run: () => retry() }]
            : chatKeepButton(keep),
        },
      );
    },
    /**
     * What had arrived is kept, or offered where an earlier answer comes back.
     * `buttons` go next to Try again; their run gets retry(options).
     */
    fail(
      words,
      partial,
      { cost, counted, model: used, tools: list, buttons = [] } = {},
    ) {
      if (done) return;
      take(list);
      const extra = { cost, counted, model: used || model };
      const { retry, keep, isEdit, message } = settle(
        partial || text,
        extra,
        "Cut off",
      );
      let back = "";
      if (keep) back = `\nThe earlier answer is back.${chatQuote(message)}`;
      else if (isEdit)
        back =
          "\nThe messages you had are back. Try again sends the changed one.";
      chatNotice(sessionId, words + back, {
        error: true,
        buttons: [
          { label: "Try again", run: () => retry() },
          ...chatKeepButton(keep),
          ...buttons.map(({ label, run }) => ({
            label,
            run: () => run(retry),
          })),
        ],
      });
      chatSay("");
    },
    /** Leave without a trace: another reply takes over, `previous` too. */
    drop() {
      if (done) return;
      close();
      put([]);
    },
  };
  keep();
  chatLive = reply;
  chatStick = true;
  chatSay("Writing an answer");
  render("chat");
  return reply;
}

/* ---------- drawing ---------- */
let chatDrawn = null;
const chatEmpty = make(
  "div",
  { class: "chat-empty" },
  make("p", { text: "Ask about your code, or say what to build." }),
  make("p", {
    class: "muted",
    text: "Type / for commands and @ to attach a file.",
  }),
);
function chatDrawMessages() {
  const session = currentSession(state);
  const id = session?.id ?? null;
  const live = chatLive?.sessionId === id ? chatLive : null;
  const messages = chatVisible(session);
  const notices = chatNotices.get(id) || [];
  const noticesAfter = (message) =>
    notices
      .filter((notice) => notice.after === message)
      .map((notice) => notice.node);
  const nodes = noticesAfter(null);
  for (const message of messages) {
    const node = chatMessageNode(message);
    node.classList.toggle("last", !live && message === messages.at(-1));
    nodes.push(node, ...noticesAfter(message));
  }
  if (live) nodes.push(live.node);
  chatPlace($("#messages"), nodes.length ? nodes : [chatEmpty]);
  if (chatDrawn !== id) chatStick = true;
  chatDrawn = id;
  if (live) live.draw();
  else chatFollow();
  $("#assistantTitle").textContent = session?.title || "New chat";
  $("#assistantSub").textContent =
    `${state.activeAgent}, ${modelFor($("#chatProvider").value) || "no model yet"}`;
}

/* ---------- buttons in the conversation ---------- */
async function chatCopy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  } catch (_) {
    // Pages opened over plain http have no clipboard.
    const box = make("textarea", { class: "sr-only", "aria-hidden": "true" });
    box.value = text;
    document.body.append(box);
    box.select();
    const copied = document.execCommand("copy");
    box.remove();
    toast(
      copied ? "Copied" : "Copying is not allowed here. Select the text first.",
    );
  }
}
/** Which file code from the chat is for: a path, or null. */
async function chatAskFile() {
  const list = make(
    "select",
    { class: "ask-field", "aria-label": "File" },
    ...Object.keys(state.files).map((path) =>
      make("option", { value: path, text: path }),
    ),
    make("option", { value: "", text: "A new file" }),
  );
  const name = make("input", {
    class: "ask-field",
    "aria-label": "Name of the new file",
    placeholder: "src/new-file.js",
    autocapitalize: "off",
    autocomplete: "off",
  });
  list.value = state.active;
  const show = () => name.classList.toggle("hidden", list.value !== "");
  list.addEventListener("change", show);
  show();
  const answer = await ask({
    title: "Which file is this for?",
    body: make("div", { class: "stack" }, list, name),
    buttons: [
      { label: "Cancel", value: null },
      {
        label: "Continue",
        kind: "primary",
        value: () => ({ path: list.value || name.value, isNew: !list.value }),
      },
    ],
  });
  if (answer === null) return null;
  const clash = answer.isNew ? pathClash(state.files, answer.path) : null;
  if (clash) toast(clash, { long: true });
  return clash ? null : normalizePath(answer.path);
}
async function chatCodeAction(button) {
  const block = button.closest(".code-block");
  const code = block.querySelector("pre").textContent;
  const action = button.dataset.codeAction;
  if (action === "copy") await chatCopy(code);
  else if (action === "insert") {
    insertAtCursor(code);
    // Below this width the chat covers the editor.
    if (state.active && !chatWide.matches)
      toast(`Inserted into ${state.active}.`, {
        action: "Show",
        run: () => {
          openAssistant(false);
          openFile(state.active);
        },
      });
  } else if (action === "apply") {
    const path = normalizePath(block.dataset.file) ?? (await chatAskFile());
    if (!path) return;
    const answer = await chatAskPart(path, code);
    if (answer === "review")
      await proposeChange({ path, content: code, label: "From the chat" });
    else if (answer === "whole") {
      // Arena and Research have answers that the chat does not know.
      const about = button.closest("#messages")
        ? "with your change"
        : `with this change:\n\n${changesBlock(path, code)}\n\nPut it`;
      sendPrompt(
        `Give me the complete new text of ${path} ${about} in one code block that names the file. Leave nothing out.`,
        { mode: "chat", items: [{ kind: "file", id: path }], images: [] },
      );
    }
  }
}
/** Models show a part of a file and name it: "review", "whole" or null. */
async function chatAskPart(path, code) {
  const before = changesNow(path);
  if (before === null) return "review";
  const total = changesLines(before).length;
  const { removed } = diffStat(before, changesFit(code, before));
  if (total < 10 || removed <= total * 0.4) return "review";
  return ask({
    title: "This looks like a part of the file",
    body: `${approvalName(path)} has ${total} lines, and this code would take the place of ${removed} of them.`,
    buttons: [
      { label: "Cancel", value: null },
      { label: "Review anyway", value: "review" },
      { label: "Ask for the whole file", value: "whole", kind: "primary" },
    ],
  });
}
function chatBranch(message) {
  const { title, messages } = currentSession(state);
  const kept = messages.slice(0, messages.indexOf(message) + 1);
  chatAddSession({ title: `${title} (copy)`, messages: kept });
  toast("This is a new chat with the messages up to there.");
}
const chatActs = {
  copy: (message) => chatCopy(message.content),
  edit: (message) => chatEdit(message),
  retry: () => chatRetry(),
  branch: (message) => chatBranch(message),
};
// Arena and Research show code blocks as well.
on(document, "click", (event) => {
  const button = event.target.closest?.("[data-code-action]");
  if (button) chatCodeAction(button);
});
on("#messages", "click", (event) => {
  const button = event.target.closest("[data-chat-act]");
  const message = chatNodeMessages.get(button?.closest(".msg"));
  if (message) chatActs[button.dataset.chatAct](message);
});
