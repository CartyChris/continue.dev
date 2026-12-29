/* The message box, what is attached to it, its menus, and sending. */
const chatBox = $("#prompt");
const chatTouch = matchMedia("(pointer: coarse)");
const chatDrafts = {
  prompt: "forgepilot-draft",
  mainPrompt: "forgepilot-draft-home",
};
const chatModes = {
  chat: "Chat reply",
  plan: "Plan",
  edit: "Edit",
  agent: "Agent",
};
const chatProvider = () => $("#chatProvider").value;
const chatFound = () => ({ files: state.files, docs: state.docs });

/* ---------- what a message points at ----------
   Attachments are kept as mentions, like @src/app.js or @"my file.txt", both in
   state.ctx (the chips) and in a sent message's ctx. */
function chatToken(item) {
  if (typeof item !== "string") return mentionToken(item.kind, item.id);
  if (item.startsWith("@")) return item;
  // Older versions and other parts keep bare names.
  if (Object.hasOwn(chatBuiltins, item)) return `@${item}`;
  const url = item.replace(/^docs:/, "");
  return state.docs.some((doc) => doc.url === url)
    ? mentionToken("doc", url)
    : mentionToken("file", item);
}
function chatTokenLabel(name) {
  const token = chatToken(name);
  const [item] = parseMentions(token, chatFound()).items;
  if (item?.kind === "file") return item.id;
  if (item?.kind === "doc")
    return state.docs.find((doc) => doc.url === item.id).title || item.id;
  return token;
}
/** The mentions in a text and its chips, and names that fit nothing. */
function chatMentions(text, chips) {
  // An @ inside code is part of the code.
  const prose = text.replace(/(`{3,}|~{3,})[^]*?(?:\1|$)|`[^`\n]+`/g, " ");
  const read = [...chips, prose].map((part) =>
    parseMentions(part, chatFound()),
  );
  const tokens = read
    .flatMap(({ items }) => items)
    .map(({ kind, id }) =>
      // The open file may be another one by the time this is read again.
      kind === "builtin" && id === "code" && state.active
        ? mentionToken("file", state.active)
        : mentionToken(kind, id),
    );
  return {
    ctx: [...new Set(tokens)],
    unknown: [...new Set(read.flatMap(({ unknown }) => unknown))],
  };
}
/** The project's changes since the newest restore point, as a patch. */
function chatDiff() {
  const point = state.checkpoints.at(-1);
  if (!point) return "";
  const before = checkpointFiles(state, point.id);
  const read = (files, path) =>
    Object.hasOwn(files, path) ? files[path] : null;
  return checkpointChanges(state, point.id)
    .map(({ path }) =>
      unifiedPatch(path, read(before, path), read(state.files, path)),
    )
    .join("\n");
}
/** The text for the model behind a list of mentions, in `share` of its room. */
function chatContext(ctx, selection = currentSelection()?.text, share = 0.6) {
  const { items, unknown } = parseMentions(
    ctx.map(chatToken).join(" "),
    chatFound(),
  );
  const wants = (id) =>
    items.some((item) => item.kind === "builtin" && item.id === id);
  const built = buildContext(items, {
    ...chatFound(),
    activePath: state.active,
    selection,
    problems: wants("problems") ? currentProblems() : "",
    diff: wants("diff") ? chatDiff() : "",
    maxTokens: Math.floor(contextBudget(chatProvider()) * share),
  });
  return { text: built.text, missing: [...built.skipped, ...unknown] };
}
/** What the 6 messages before a new one had attached, as it is now. */
function chatEarlier(messages, ctx) {
  const sent = messages.filter(({ role }) => role === "user").slice(-6);
  sent.reverse();
  const tokens = new Set(sent.flatMap((message) => message.ctx || []));
  for (const token of ctx) tokens.delete(token);
  const selected = sent.find(({ ctx: had }) => had?.includes("@selection"));
  const { text } = chatContext(
    [...tokens],
    chatSelections.get(selected) ?? "",
    0.25,
  );
  return text && `Earlier attached, as it is now:\n\n${text}`;
}

/* ---------- sending ---------- */
function chatOverBudget() {
  if (!overBudget()) return false;
  openAssistant(true);
  chatNotice(
    state.sessionId,
    `This chat has reached your spending limit of ${money(state.settings.spendLimit)}. Raise the limit in Settings, or start a new chat.`,
    {
      buttons: [{ label: "Open Settings", run: () => chatLeave("settings") }],
    },
  );
  return true;
}
/**
 * Start sending. Returns the running work, or null when nothing was sent; the
 * reason has been shown then, and the caller keeps the text.
 * Without `items` and `images`, what is attached to the message box goes along.
 */
function chatStart(
  text,
  {
    mode: given,
    items,
    images,
    regenerate = false,
    model,
    extra = [],
    replaces,
    file,
  } = {},
) {
  const again = regenerate
    ? currentSession(state)?.messages.findLast(({ role }) => role === "user")
    : null;
  const wanted = given ?? again?.mode ?? state.mode;
  const mode = Object.hasOwn(chatModes, wanted) ? wanted : "chat";
  if (regenerate && !again) return null;
  const chips = [...extra, ...(items || state.ctx)].map(chatToken);
  const pictures = (images || chatImages).slice(0, 6);
  if (!again && !text.trim() && !chips.length && !pictures.length) return null;
  // An earlier message is about the file it was sent for, not the open one.
  const about = again ?? (replaces?.mode === "edit" ? replaces : null);
  const named = file ?? about?.file;
  const path = named ?? state.active;
  if (mode === "edit" && !Object.hasOwn(state.files, path)) {
    toast(
      named
        ? `${approvalName(named)} is no longer in this project. Open the file to change, and send a new message.`
        : "Open a file first, then say what to change in it.",
      { long: Boolean(named) },
    );
    return null;
  }
  if (chatOverBudget()) return null;
  const task = beginTask(chatModes[mode]);
  if (!task) return null;
  openAssistant(true);
  return chatRun(task, {
    ...{ text, mode, chips, pictures, model, again, replaces, path },
    clearChips: !again && !items,
    clearImages: !again && !images,
  });
}
/** Resolves to true when the message was sent and answered, or failed. */
async function sendPrompt(text, options) {
  const run = chatStart(String(text ?? ""), options);
  if (!run) return false;
  await run;
  return true;
}
const chatRetry = (options) => chatStart("", { ...options, regenerate: true });
/** Send a changed message again, in the place of the one that is back. */
const chatResend = (message, replaces, options) =>
  chatStart(message.content, {
    mode: message.mode,
    items: message.ctx || [],
    images: message.images || [],
    file: message.file,
    replaces,
    ...options,
  });

// Selected text is gone when a message is tried again, so it is remembered.
const chatSelections = new WeakMap();
/** Everything up to the first await happens at once, before the box is emptied. */
async function chatRun(task, options) {
  const { text, mode, chips, pictures, model, again, replaces, path } = options;
  const provider = chatProvider();
  const { sessions } = state;
  let previous = [];
  try {
    let message = again;
    let unknown = [];
    const { messages = [] } = currentSession(state) || {};
    if (again) {
      const end = messages.indexOf(again) + 1;
      previous = messages.slice(end);
      state = truncateFrom(state, end);
    } else {
      if (messages.includes(replaces)) {
        const at = messages.indexOf(replaces);
        previous = messages.slice(at);
        state = truncateFrom(state, at);
      }
      const mentions = chatMentions(text, chips);
      unknown = mentions.unknown;
      message = {
        role: "user",
        content: text.trim() ? text : "Please look at what I attached.",
        mode, // for Try again and Edit
      };
      if (mode === "edit") message.file = path;
      if (mentions.ctx.length) message.ctx = mentions.ctx;
      if (pictures.length) message.images = pictures;
      state = appendMessage(state, message);
      message = currentSession(state).messages.at(-1);
      chatSelections.set(message, currentSelection()?.text);
      if (options.clearChips) state = { ...state, ctx: [] };
      if (options.clearImages) chatImages = [];
    }
    save();
    chatRunning = state.sessionId;
    chatForgetAttempt(chatRunning);
    const context = chatContext(
      message.ctx || [],
      chatSelections.get(message) ?? "",
    );
    // An edit sends one file whole, and needs the room for that.
    const sent = currentSession(state).messages;
    const earlier =
      mode !== "edit" &&
      chatEarlier(sent.slice(0, sent.indexOf(message)), message.ctx || []);
    const content = composeUserContent(
      message.content,
      [earlier, context.text].filter(Boolean).join("\n\n"),
      message.images,
    );
    const reply = startReply({
      model: modelFor(provider, model) || "",
      previous,
    });
    if (unknown.length)
      addNotice(
        `No file or page is called ${unknown.join(", ")}, so nothing was attached for it.`,
      );
    if (context.missing.length)
      addNotice(
        `Not attached: ${context.missing.join(", ")}. It is empty, gone or too long.`,
      );
    render("chat", "side");
    if (mode === "agent" || mode === "plan")
      await runAgentTask({ content, reply, task, provider, mode });
    else if (mode === "edit") {
      const selection = currentSelection();
      await editFileWithAI(path, content, {
        selection: selection?.path === path ? selection : null,
        provider,
        reply,
        task,
      });
    } else {
      const history = modelMessages(currentSession(state));
      const last = history.findLastIndex(({ role }) => role === "user");
      history[last] = { role: "user", content };
      await chatAnswer({
        messages: [
          { role: "system", content: systemPrompt("chat") },
          ...history,
        ],
        ...{ reply, task, provider, model },
      });
    }
  } catch (error) {
    if (isAbort(error)) chatLive?.finish({ stopped: true });
    else if (chatLive) chatLive.fail(error.message);
    else {
      if (previous.length) state = { ...state, sessions };
      toast(`This was not sent. ${error.message}`, { long: true });
    }
  } finally {
    chatLive?.finish({ stopped: task.signal.aborted });
    chatRunning = null;
    task.end();
    buzz(12);
  }
}
async function chatAnswer({ messages, reply, task, provider, model }) {
  let result;
  try {
    result = await callModel({
      messages,
      provider,
      model,
      signal: task.signal,
      onText: reply.text,
      onReasoning: reply.reasoning,
      chat: reply.sessionId,
    });
  } catch (error) {
    if (isAbort(error)) {
      const { partial: text, cost } = error;
      return reply.finish({ text, cost, counted: true, stopped: true });
    }
    return chatFailed({ messages, reply, task, provider, model, error });
  }
  if (result.dropped)
    reply.note("The oldest messages did not fit and were left out.");
  if (result.finishReason === "length")
    reply.note(
      "The answer reached the length limit. Ask to continue, or raise the limit in Settings.",
    );
  if (!result.text.trim())
    return reply.fail(
      "The model sent an empty answer. Try again, or pick another model.",
    );
  return reply.finish({ ...result, counted: true });
}
/** An answer failed: say why, and use or offer the fallback model. */
function chatFailed({ messages, reply, task, provider, model, error }) {
  const used = modelFor(provider, model);
  const other = modelFor(provider, state.fallbackModel);
  const noKey = providerOf(provider) === "openrouter" && !sessionKey;
  const paid = { cost: error.cost, counted: true };
  if (!used || noKey)
    return reply.fail(error.message, error.partial, {
      buttons: [{ label: "Open Models", run: () => chatLeave("models") }],
    });
  const choice = state.settings.fallback;
  if (choice === "stop" || model || !other || other === used)
    return reply.fail(error.message, error.partial, paid);
  if (choice === "ask")
    return reply.fail(error.message, error.partial, {
      ...paid,
      buttons: [
        {
          label: `Try ${other}`,
          run: (retry) => retry({ mode: "chat", model: state.fallbackModel }),
        },
      ],
    });
  // The earlier messages come back only when the fallback fails too.
  const { previous } = reply;
  if (previous.length) reply.drop();
  else {
    const { partial: text } = error;
    reply.finish({ ...paid, text, stopped: Boolean(text) });
  }
  chatNotice(
    reply.sessionId,
    `${used} did not work: ${error.message} Trying ${other} instead.`,
  );
  return chatAnswer({
    ...{ messages, task, provider, model: state.fallbackModel },
    reply: startReply({ model: other, previous, chat: reply.sessionId }),
  });
}
/** Go to another view; on small screens the chat covers it, so close it. */
function chatLeave(view) {
  switchView(view);
  if (!chatWide.matches) openAssistant(false);
}

/** Ask for a summary and go on in a new chat that starts with it. */
async function chatShorten() {
  const session = currentSession(state);
  if (!session?.messages.length) return toast("There is nothing to shorten.");
  if (chatOverBudget()) return undefined;
  const task = beginTask("Shortening");
  if (!task) return undefined;
  toast("Writing a summary of this chat.", { long: true });
  try {
    const result = await callModel({
      messages: [
        { role: "system", content: systemPrompt("chat") },
        ...modelMessages(session),
        {
          role: "user",
          content:
            "Summarize this conversation so that it can go on without the messages above. Keep the goal, decisions, file names, open problems and next steps. Leave out small talk.",
        },
      ],
      provider: chatProvider(),
      signal: task.signal,
      chat: session.id,
    });
    if (!result.text.trim()) throw new Error("The model sent no summary.");
    chatAddSession(
      {
        title: session.title,
        messages: [
          {
            role: "user",
            content: "Go on from a summary of our earlier chat.",
            at: Date.now(),
          },
          {
            role: "assistant",
            content: result.text,
            model: result.model,
            at: Date.now(),
          },
        ],
      },
      state.sessionId === session.id,
    );
    toast("A new chat starts from the summary. The full one is still there.", {
      long: true,
    });
  } catch (error) {
    if (!isAbort(error))
      toast(`The chat was not shortened. ${error.message}`, { long: true });
  } finally {
    task.end();
  }
  return undefined;
}
on("#shortenBtn", "click", chatShorten);

/* ---------- the box ---------- */
function chatGrow(box) {
  box.style.height = "auto";
  if (box.scrollHeight) box.style.height = `${box.scrollHeight + 2}px`;
}
let chatMeterTimer = 0;
/** After every change of a box's text, typed or not. */
function chatChanged(box = chatBox) {
  chatGrow(box);
  localSet(chatDrafts[box.id], box.value || null);
  if (box !== chatBox) {
    chatSuggestSoon();
    return;
  }
  clearTimeout(chatMeterTimer);
  chatMeterTimer = setTimeout(chatDrawMeter, 250);
}
function chatSetText(text, box = chatBox) {
  box.value = text;
  box.setSelectionRange(text.length, text.length);
  chatCloseMenu();
  chatChanged(box);
}
function chatInsert(text) {
  const at = chatBox.selectionEnd;
  const { value } = chatBox;
  const lead = at && !/\s/.test(value[at - 1]) ? " " : "";
  chatBox.setRangeText(lead + text, at, at, "end");
  chatBox.focus();
  chatChanged();
}
/** Add text to the message box at the caret, and show the box. */
function insertIntoPrompt(text) {
  openAssistant(true);
  if (text.startsWith("/")) {
    // A command only works at the start; what was typed becomes its text.
    chatSetText(text + chatBox.value);
    chatBox.focus();
    return;
  }
  const next = chatBox.value[chatBox.selectionEnd];
  const open = /\s$/.test(text) || (next && /\s/.test(next));
  chatInsert(open ? text : `${text} `);
}

function chatSend(box, text, options) {
  const editing = box === chatBox ? chatEditing : null;
  const run = chatStart(text, { ...options, replaces: editing?.message });
  if (!run) return false;
  chatEditing = null;
  chatSetText("", box);
  if (editing) chatPutBack(editing);
  render("chat", "side");
  return true;
}
/** Send what is in a box, or run it when it starts with a command. */
function chatSubmit(box) {
  chatStopVoice();
  const text = box.value;
  const [, name, rest] = /^\/(\S+)\s*([^]*)$/.exec(text) || [];
  const command = chatCommandList().find(
    (item) => item.name === name?.toLowerCase(),
  );
  if (command) chatCommand(command, rest, box);
  else chatSend(box, text);
}
function chatBoxKey(event) {
  // 229: Enter that ends the writing of a Japanese or Chinese word.
  if (event.isComposing || event.keyCode === 229) return;
  if (event.currentTarget === chatBox && chatMenuKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (event.key !== "Enter") return;
  const always = event.metaKey || event.ctrlKey;
  if (!always && (event.shiftKey || chatTouch.matches)) return;
  event.preventDefault();
  chatSubmit(event.currentTarget);
}
for (const box of [chatBox, $("#mainPrompt")]) {
  on(box, "keydown", chatBoxKey);
  on(box, "input", () => chatChanged(box));
}
on("#sendPrompt", "click", () => chatSubmit(chatBox));
on("#sendMain", "click", () => chatSubmit($("#mainPrompt")));
on("#stopBtn", "click", stopTask);

/* ---------- changing an earlier message ---------- */
let chatEditing = null; // { message, sessionId } and what was in the box
function chatPutBack({ text, ctx, images, mode, editMode }) {
  // A mode that was picked during the edit stays.
  const kept = editMode && state.mode !== editMode ? state.mode : mode;
  state = { ...state, ctx, mode: kept };
  chatImages = images;
  save();
  chatSetText(text);
}
function chatEdit(message) {
  if (chatEditing) chatCancelEdit();
  const mode = Object.hasOwn(chatModes, message.mode ?? "")
    ? message.mode
    : state.mode;
  chatEditing = {
    message,
    sessionId: state.sessionId,
    text: chatBox.value,
    ctx: state.ctx,
    images: chatImages,
    mode: state.mode,
    editMode: mode,
  };
  // Mentions in the text are found again when it is sent.
  const typed = new Set(chatMentions(message.content, []).ctx);
  chatPutBack({
    text: message.content,
    ctx: (message.ctx || []).filter((token) => !typed.has(token)),
    images: message.images || [],
    mode,
  });
  chatBox.focus();
  render("chat", "side");
}
function chatCancelEdit() {
  const before = chatEditing;
  chatEditing = null;
  chatPutBack(before);
  render("chat", "side");
}
on("#cancelEdit", "click", chatCancelEdit);

/* ---------- commands ---------- */
const chatCommands = [
  { name: "plan", detail: "Make a plan, change nothing", mode: "plan" },
  { name: "agent", detail: "Let the agent do the work", mode: "agent" },
  { name: "edit", detail: "Change the open file", mode: "edit" },
  {
    name: "test",
    detail: "Write tests for the open file",
    about: (path) =>
      `Write tests for ${path}. Cover the normal cases and the edge cases, and give the complete test file.`,
  },
  {
    name: "review",
    detail: "Look for problems in the open file",
    about: (path) =>
      `Review ${path} for bugs, security problems and unclear code. Point to the lines.`,
  },
  {
    name: "explain",
    detail: "Explain the open file",
    about: (path) => `Explain ${path} step by step, in plain words.`,
  },
  {
    name: "fix",
    detail: "Fix the open file",
    about: (path) =>
      `Find and fix the problems in ${path}. Say what was wrong.`,
  },
  {
    name: "docs",
    detail: "Save a page to use as reference",
    run: (rest) => {
      chatLeave("docs");
      const field = $("#docsUrl");
      if (!field) return "";
      if (rest) field.value = rest;
      field.focus();
      return "";
    },
  },
  {
    name: "share",
    detail: "Share or save this chat",
    run: (rest) => {
      shareChat();
      return rest;
    },
  },
  {
    name: "new",
    detail: "Start a new chat",
    run: (rest) => {
      newChat();
      return rest;
    },
    thenSend: true,
  },
  {
    name: "help",
    detail: "Show all commands",
    run: (rest) => {
      openAssistant(true);
      const lines = chatCommandList().map(
        ({ name, detail }) => `/${name}: ${detail}`,
      );
      chatNotice(
        state.sessionId,
        `${lines.join("\n")}\n\nType @ to attach a file, a saved page or the selected text.`,
      );
      return rest;
    },
  },
];
/** The built-in commands and the person's saved prompts. */
function chatCommandList() {
  const own = state.prompts.map(({ name, description, prompt }) => ({
    name: name.trim().toLowerCase().replace(/\s+/g, "-"),
    detail: description || "Saved prompt",
    prompt,
  }));
  const isBuiltIn = (name) => chatCommands.some((item) => item.name === name);
  return [
    ...chatCommands,
    ...own.filter(({ name }) => name && !isBuiltIn(name)),
  ];
}
function chatSetMode(mode) {
  state = { ...state, mode };
  save();
  render("chat", "side");
}
/** Run a command that was typed and sent; `rest` is what follows its name. */
function chatCommand(command, rest, box) {
  const argument = rest.trim() ? rest : "";
  if (command.mode) {
    if (argument && !chatSend(box, argument, { mode: command.mode })) return;
    if (!argument) chatSetText("", box);
    chatSetMode(command.mode);
    if (!argument) toast(`${chatModes[command.mode]} mode. Say what to do.`);
  } else if (command.about) {
    if (!state.active) {
      toast("Open a file first.");
      return;
    }
    const text = [command.about(state.active), argument].filter(Boolean);
    // In edit mode the answer would replace the file.
    const talk = state.mode === "edit" && command.name !== "fix";
    chatSend(box, text.join("\n\n"), {
      mode: talk ? "chat" : state.mode,
      extra: [{ kind: "file", id: state.active }],
    });
  } else if (command.run) {
    chatSetText("", box);
    const left = command.run(argument);
    chatSetText(left, box);
    if (left && command.thenSend) chatSend(box, left);
  } else {
    // Prompts from Continue say where the text goes, others get it at the end.
    const place = /\{\{\{?\s*input\s*\}?\}\}/g;
    const text = place.test(command.prompt)
      ? command.prompt.replace(place, () => argument)
      : [command.prompt, argument].filter(Boolean).join("\n\n");
    chatSend(box, text);
  }
}
/** Picked from the menu: what can happen now happens, and the text stays. */
function chatPickCommand(command) {
  const rest = chatBox.value.replace(/^\/\S*\s*/, "");
  if (command.mode) {
    chatSetText(rest);
    chatSetMode(command.mode);
  } else if (command.run) {
    chatSetText("");
    chatSetText(command.run(rest));
  } else chatSetText(`/${command.name} ${rest}`);
}

/* ---------- the menu for / and @ ---------- */
const chatBuiltins = {
  code: "The open file",
  docs: "All saved pages",
  problems: "Errors from checks and runs",
  diff: "Changes since the last restore point",
  tree: "The list of files",
  selection: "The text you selected",
};
let chatMenu = { items: [], at: 0 };
function chatCloseMenu() {
  chatMenu = { items: [], at: 0 };
  $("#slashMenu").classList.add("hidden");
  $("#slashMenu").replaceChildren();
  chatBox.removeAttribute("aria-activedescendant");
}
function chatMenuItems() {
  const caret = chatBox.selectionStart;
  const before = chatBox.value.slice(0, caret);
  const slash = /^\/(\S*)$/.exec(before);
  if (slash)
    return chatCommandList()
      .filter(({ name }) => name.startsWith(slash[1].toLowerCase()))
      .map((command) => ({
        label: `/${command.name}`,
        detail: command.detail,
        isTyped: command.name === slash[1].toLowerCase(),
        pick: () => chatPickCommand(command),
      }));
  const mention = /(?:^|[\s([])@([^\s@"]*)$/.exec(before);
  if (!mention) return [];
  const query = mention[1];
  const pick = (kind, id) => () => {
    const after = /^\S*/.exec(chatBox.value.slice(caret))[0].length;
    const next = chatBox.value[caret + after];
    const token = mentionToken(kind, id);
    chatBox.setRangeText(
      next && /\s/.test(next) ? token : `${token} `,
      caret - query.length - 1,
      caret + after,
      "end",
    );
    chatCloseMenu();
    chatChanged();
  };
  return [
    ...Object.entries(chatBuiltins)
      .filter(([id]) => id.startsWith(query.toLowerCase()))
      .map(([id, detail]) => ({
        label: `@${id}`,
        detail,
        pick: pick("builtin", id),
      })),
    ...rankSuggestions(query, chatFound()).map(({ kind, id, label }) => ({
      label,
      detail: kind === "doc" && label !== id ? id : "",
      pick: pick(kind, id),
    })),
  ];
}
function chatUpdateMenu() {
  const items = chatMenuItems();
  if (!items.length) return chatCloseMenu();
  chatMenu = { items, at: 0 };
  $("#slashMenu").classList.remove("hidden");
  $("#slashMenu").replaceChildren(
    ...items.map((item, index) =>
      make(
        "button",
        {
          type: "button",
          id: `slashItem${index}`,
          role: "option",
          tabindex: "-1",
          onclick: () => chatPick(item),
        },
        make("span", { text: item.label }),
        make("small", { class: "muted", text: item.detail }),
      ),
    ),
  );
  return chatMark(0);
}
function chatMark(at) {
  const { length } = chatMenu.items;
  chatMenu.at = (at + length) % length;
  const buttons = $$("#slashMenu button");
  buttons.forEach((button, index) => {
    button.classList.toggle("active", index === chatMenu.at);
    button.setAttribute("aria-selected", String(index === chatMenu.at));
  });
  chatBox.setAttribute("aria-activedescendant", `slashItem${chatMenu.at}`);
  buttons[chatMenu.at].scrollIntoView({ block: "nearest" });
}
function chatPick(item) {
  item.pick();
  chatCloseMenu();
  chatBox.focus();
}
/** True when the key was for the menu. */
function chatMenuKey(event) {
  const { items, at } = chatMenu;
  if (!items.length || event.metaKey || event.ctrlKey) return false;
  if (event.key === "ArrowDown") chatMark(at + 1);
  else if (event.key === "ArrowUp") chatMark(at - 1);
  else if (event.key === "Escape") chatCloseMenu();
  else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
    // A command typed in full is ready to be sent.
    if (event.key === "Enter" && items[at].isTyped && !chatTouch.matches)
      return false;
    chatPick(items[at]);
  } else return false;
  return true;
}
on(chatBox, "input", chatUpdateMenu);
on(chatBox, "blur", chatCloseMenu);
// Keeps the box focused, and with it the phone keyboard open.
on("#slashMenu", "mousedown", (event) => event.preventDefault());

/* ---------- attaching ---------- */
function chatAttach(kind, id) {
  const token = mentionToken(kind, id);
  if (!state.ctx.includes(token))
    state = { ...state, ctx: [...state.ctx, token] };
  save();
  render("chat");
}
on("#attachBtn", "click", () =>
  openSheet(
    [
      {
        icon: "image",
        label: "Picture",
        detail: "Or paste one into the message",
        run: () => $("#imageInput").click(),
      },
      state.active && {
        icon: "file",
        label: "Open file",
        detail: state.active,
        run: () => chatAttach("file", state.active),
      },
      currentSelection()?.text && {
        icon: "edit",
        label: "Selected text",
        run: () => chatAttach("builtin", "selection"),
      },
      {
        icon: "search",
        label: "Another file or saved page",
        detail: "Find it by name",
        run: () => {
          chatInsert("@");
          chatUpdateMenu();
        },
      },
      {
        icon: "upload",
        label: "File from this device",
        detail: "Adds it to the project first",
        run: () => openImport(),
      },
    ].filter(Boolean),
    "Attach",
  ),
);

let chatImages = []; // data: URLs
/** Read a picture file and make it small enough to send. */
async function chatReadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("unreadable"));
      image.src = url;
    });
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) throw new Error("empty");
    const scale = Math.min(1, 1568 / Math.max(width, height));
    const canvas = make("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    if (file.type !== "image/jpeg") {
      const png = canvas.toDataURL("image/png");
      if (png.length < 200000) return png;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return png;
    }
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}
const chatIsImage = (file) =>
  /^image\//.test(file.type) && file.type !== "image/svg+xml";
async function chatAddImages(files) {
  for (const file of files) {
    if (chatImages.length >= 6) {
      toast("A message can have 6 pictures at most.");
      return;
    }
    try {
      const url = await chatReadImage(file);
      if (chatImages.length < 6) chatImages = [...chatImages, url];
      render("chat");
    } catch (_) {
      toast(`${file.name || "This picture"} could not be opened.`);
    }
  }
}
/** Pictures go with the message, everything else into the project. */
function chatTakeFiles(files) {
  chatAddImages(files.filter(chatIsImage));
  const others = files.filter((file) => !chatIsImage(file));
  if (others.length) openImport(others);
}
on("#imageInput", "change", (event) => {
  const files = [...event.target.files];
  event.target.value = "";
  chatAddImages(files);
});
on(chatBox, "paste", (event) => {
  const data = event.clipboardData;
  const files = [...(data?.files || [])];
  if (!files.length) return;
  // Copied table cells come as a picture and as text; the text is wanted,
  // unless it is only the name of the file.
  const text = data.getData("text/plain").trim();
  if (text && !files.some(({ name }) => name === text)) return;
  event.preventDefault();
  chatTakeFiles(files);
});
on("#composer", "dragover", (event) => {
  if (!event.dataTransfer?.types?.includes("Files")) return;
  event.preventDefault();
  $("#composer").classList.add("dropping");
});
on("#composer", "dragleave", () => $("#composer").classList.remove("dropping"));
on("#composer", "drop", (event) => {
  $("#composer").classList.remove("dropping");
  const files = [...(event.dataTransfer?.files || [])];
  if (!files.length) return;
  event.preventDefault();
  chatTakeFiles(files);
});

/* ---------- speaking ---------- */
const chatRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;
let chatVoice = null;
function chatStopVoice() {
  if (!chatVoice) return;
  const { recognition } = chatVoice;
  chatVoice = null;
  $("#micBtn").setAttribute("aria-pressed", "false");
  $("#micBtn").setAttribute("aria-label", "Speak");
  try {
    recognition.stop();
  } catch (_) {
    // it had not started
  }
}
function chatStartVoice() {
  const recognition = new chatRecognition();
  const from = chatBox.selectionEnd;
  const { value } = chatBox;
  const voice = { recognition };
  const lead = from && !/\s/.test(value[from - 1]) ? " " : "";
  const next = value[from];
  const tail = next && !/\s/.test(next) ? " " : "";
  let to = from;
  recognition.lang = navigator.language || "en-US";
  recognition.interimResults = true;
  recognition.onresult = (event) => {
    if (chatVoice !== voice) return;
    const words = [...event.results].map((result) => result[0].transcript);
    const text = lead + words.join("").trim() + tail;
    // Replaces only what this dictation wrote itself.
    chatBox.setRangeText(text, from, to, "end");
    to = from + text.length;
    chatChanged();
  };
  recognition.onend = () => {
    if (chatVoice === voice) chatStopVoice();
  };
  recognition.onerror = ({ error }) => {
    if (chatVoice !== voice) return;
    chatStopVoice();
    if (error === "not-allowed" || error === "service-not-allowed")
      toast("The microphone is off for this page. Allow it in your browser.");
    else if (error !== "no-speech" && error !== "aborted")
      toast("Speech was not understood. Try again.");
  };
  chatVoice = voice;
  $("#micBtn").setAttribute("aria-pressed", "true");
  $("#micBtn").setAttribute("aria-label", "Stop listening");
  buzz(15);
  try {
    recognition.start();
  } catch (_) {
    chatStopVoice();
  }
}
$("#micBtn").classList.toggle("hidden", !chatRecognition);
on("#micBtn", "click", () => (chatVoice ? chatStopVoice() : chatStartVoice()));
// Typing takes over from the microphone.
on(chatBox, "input", chatStopVoice);

/* ---------- drawing ---------- */
const chatSizes = new WeakMap(); // message -> tokens
function chatMessageSize(message) {
  if (!chatSizes.has(message)) chatSizes.set(message, messageTokens([message]));
  return chatSizes.get(message);
}
function chatDrawMeter() {
  const messages = chatVisible(currentSession(state));
  const text = chatBox.value;
  const { ctx } = chatMentions(text, state.ctx);
  const hasMore = text || ctx.length || chatImages.length;
  $("#chatMeter").classList.toggle("hidden", !messages.length && !hasMore);
  if (!messages.length && !hasMore) return;
  let used = estimateTokens(systemPrompt("chat"));
  for (const message of messages) used += chatMessageSize(message);
  used += estimateTokens(text) + chatImages.length * 1000;
  if (ctx.length) used += estimateTokens(chatContext(ctx).text);
  if (state.mode !== "edit") used += estimateTokens(chatEarlier(messages, ctx));
  const size = contextBudget(chatProvider());
  const share = Math.min(1, used / size);
  $("#chatMeterText").textContent =
    `About ${tokenText(used)} of ${tokenText(size)}`;
  $("#chatMeterText").title = "How much of what the model can read is in use";
  $("#chatMeterBar").style.width = `${Math.round(share * 100)}%`;
  const isFull = share > 0.8;
  $("#chatMeter").classList.toggle("full", isFull);
  $("#shortenBtn").classList.toggle("hidden", !isFull || !messages.length);
}
/** The name of the model in use when it cannot see pictures, else "". */
function chatBlindModel() {
  const info = modelInfo(modelFor(chatProvider()));
  const kinds = info?.input_modalities ?? info?.architecture?.input_modalities;
  return Array.isArray(kinds) && !kinds.includes("image")
    ? info.name || info.id
    : "";
}
function chatDrawComposer() {
  if (chatEditing && chatEditing.sessionId !== state.sessionId) {
    const before = chatEditing;
    chatEditing = null;
    chatPutBack(before);
  }
  $("#chatEditing").classList.toggle("hidden", !chatEditing);
  $("#chatMode").value = state.mode;
  const chips = () =>
    state.ctx.map((token) =>
      make(
        "button",
        {
          type: "button",
          class: "badge",
          "aria-label": `Remove ${chatTokenLabel(token)}`,
          onclick: () => {
            state = { ...state, ctx: state.ctx.filter((c) => c !== token) };
            save();
            render("chat");
          },
        },
        make("span", { text: chatTokenLabel(token) }),
        icon("close"),
      ),
    );
  $("#ctxChips").replaceChildren(...chips());
  $("#homeChips").replaceChildren(...chips());
  $("#chatThumbs").replaceChildren(
    ...chatImages.map((url, index) =>
      make(
        "button",
        {
          type: "button",
          "aria-label": `Remove picture ${index + 1}`,
          onclick: () => {
            chatImages = chatImages.filter((_, at) => at !== index);
            render("chat");
          },
        },
        make("img", { src: url, alt: "" }),
        icon("close"),
      ),
    ),
  );
  const blind = chatImages.length ? chatBlindModel() : "";
  $("#visionWarning").classList.toggle("hidden", !blind);
  $("#visionWarning").textContent = blind
    ? `${blind} cannot see pictures. Pick another model, or remove them.`
    : "";
  chatDrawMeter();
}
on("#chatMode", "change", (event) => chatSetMode(event.target.value));
on("#chatProvider", "change", () => render("chat"));
/** For Models: the main model that was just picked is what the chat uses. */
function chatFollowMainModel() {
  $("#chatProvider").value = "auto";
  render("chat");
}
when("boot", () => {
  for (const box of [chatBox, $("#mainPrompt")])
    chatSetText(localGet(chatDrafts[box.id]) || "", box);
  state = { ...state, ctx: state.ctx.map(chatToken) };
  openAssistant(
    chatWide.matches && localGet("forgepilot-assistant") !== "closed",
  );
  render("chat");
});
