/* The agent: gives the model tools, asks before it acts, tells the chat. */
const agentUiSession = (reply) =>
  state.sessions.find((session) => session.id === reply?.sessionId) ??
  currentSession(state);

/** The chat so far, its last user message replaced by what goes with it. */
function agentUiMessages(session, content) {
  const messages = session?.messages ?? [];
  const at = messages.findLastIndex((message) => message.role === "user");
  const before = modelMessages({
    messages: at < 0 ? messages : messages.slice(0, at),
  });
  return [...before, { role: "user", content }];
}

const agentUiAsked = (session) =>
  session?.messages.findLast((message) => message.role === "user")?.content;
/** For money spent by a chat; the message it was for only shows it. */
function agentUiAddCost(id, cost) {
  if (!cost) return;
  chatMessages(id, (messages) => messages, { cost });
  render("side");
}

/** Opens a question with `show`; Stop closes it, which answers null. */
async function agentUiQuestion(signal, show) {
  if (signal.aborted) return null;
  const answer = show();
  const dialog = document.body.lastElementChild; // ask() has just added it
  const close = () => dialog.close();
  signal.addEventListener("abort", close);
  try {
    return await answer;
  } finally {
    signal.removeEventListener("abort", close);
  }
}

/**
 * The agent's own question. The words are the model's, so the title and the
 * warning are ours, and an answer that holds a key goes nowhere.
 */
async function agentUiAskPerson(question, signal) {
  const text = String(question).split(/\r?\n/).map(approvalName).join("\n");
  const field = make("textarea", {
    class: "ask-field",
    rows: 3,
    "aria-label": "Your answer",
  });
  field.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    field.closest("dialog").querySelector(".primary").click();
  });
  let refused = false;
  for (;;) {
    const body = make(
      "div",
      { class: "stack" },
      make("p", { class: "agent-question", text }),
      make("p", {
        class: "muted",
        text: "Never type passwords or keys here.",
      }),
      refused &&
        make("p", {
          class: "approval-warning",
          role: "alert",
          text: "Your answer was not sent, because it has a key in it. Take the key out and try again.",
        }),
      field,
    );
    const answer = await agentUiQuestion(signal, () =>
      ask({
        title: "The agent asks",
        body,
        focus: field,
        buttons: [
          { label: "Cancel", value: null },
          {
            label: "Answer",
            value: () => field.value.trim() || null,
            kind: "primary",
          },
        ],
      }),
    );
    refused =
      answer !== null &&
      ((sessionKey && answer.includes(sessionKey)) ||
        /sk-[A-Za-z0-9_-]{16,}/.test(answer));
    if (!refused) return answer;
  }
}

async function agentUiAskWrites(signal) {
  const asks = state.settings.toolPolicy.write !== "auto";
  const answer = await agentUiQuestion(signal, () =>
    ask({
      title: "Let the agent change files in this project?",
      body: asks
        ? "It shows you each change first and waits for your answer."
        : "Your settings let it make changes without asking each time. You can undo them afterwards.",
      buttons: [
        { label: "Read only", value: "no" },
        { label: "Always", value: "always" },
        { label: "This time", value: "once", kind: "primary" },
      ],
    }),
  );
  if (answer === "always") {
    state = { ...state, settings: { ...state.settings, writes: true } };
    save();
    render("settings");
  }
  return answer === "always" || answer === "once";
}

function agentUiTitle(name, args) {
  const file = args.path ?? "a file"; // missing when the call is broken
  const titles = {
    read_file: `Read ${file}`,
    list_files: "List the files",
    search_files: `Search for "${args.query ?? ""}"`,
    edit_file: `Edit ${file}`,
    write_file: `Write ${file}`,
    rename_file: `Rename ${args.from ?? file} to ${args.to ?? "a new name"}`,
    delete_file: `Delete ${file}`,
    view_diff: "Look at the changes",
    check_file: `Check ${file}`,
    run_js: args.path ? `Run ${args.path}` : "Run code",
    ask_user: "Ask you a question",
  };
  return approvalName(Object.hasOwn(titles, name) ? titles[name] : name);
}

function agentUiEnding({ reason, text, steps }, canRaise) {
  const endings = {
    cut: `The answer reached the length limit before it was complete, so this step was not done.${canRaise ? "" : " This model cannot write longer answers. Ask for smaller steps, or pick another model."}`,
    limit: `It stopped after ${plural(steps, "step")}, the limit in Settings. Ask it to continue to go on.`,
    budget:
      "It stopped because this chat reached your spend limit. You can raise it in Settings.",
    stuck: "It stopped because the same step kept failing.",
  };
  return (
    [text, endings[reason]].filter(Boolean).join("\n\n") ||
    "The model finished without an answer."
  );
}

const agentUiFileList = (paths) =>
  paths.slice(0, 3).map(approvalName).join(", ") +
  (paths.length > 3 ? ` and ${paths.length - 3} more` : "");

/**
 * Says which files a run changed, with Undo. `run`: the restore point, and
 * [path, mark of what the run left there] for each file.
 */
function agentUiTellChanges(id, run, after) {
  const paths = run.files.map(([path]) => path).sort();
  chatNotice(
    id,
    `Changed ${plural(paths.length, "file")}: ${agentUiFileList(paths)}`,
    {
      after,
      buttons: [{ label: "Review", run: () => changesShow(run.point) }],
    },
  );
  chatNotice(id, "Not what you wanted? Put the files back as they were.", {
    after,
    buttons: [{ label: "Undo", run: () => changesUndoRun(run) }],
  });
}

/**
 * Runs the agent (or the planner, which can only read) for the chat's last
 * message. `content` is that message with its context and images. Resolves to
 * { reason, changed }; `reply` has been finished or failed by then.
 */
async function runAgentTask({ content, reply, task: given, provider, mode }) {
  const task = given ?? beginTask(mode === "plan" ? "The plan" : "The agent");
  if (!task) return null;
  try {
    return await agentUiRun({ content, reply, task, provider, mode });
  } catch (error) {
    reply.fail(error.message, "");
    return { reason: "error", changed: [] };
  } finally {
    if (!given) task.end();
  }
}

async function agentUiRun({ content, reply, task, provider, mode }) {
  const { signal } = task;
  const session = agentUiSession(reply);
  const label = `Before: ${titleFrom(agentUiAsked(session) || "the agent's changes")}`;
  let mayWrite = false;
  if (
    mode === "agent" &&
    !state.settings.writes &&
    state.settings.toolPolicy.write !== "off"
  )
    mayWrite = await agentUiAskWrites(signal);

  let cost = 0;
  let model = modelFor(provider);
  let asking = null; // the request that is on its way
  let point = null; // the restore point made before the first change
  let start = null; // the files at that point
  const marks = new Map(); // path -> mark of what this run left there
  let step = 0;
  let said = "";
  let shortened = false;
  const lines = new Map();
  const show = (id, change) => {
    const line = { ...lines.get(id), ...change };
    lines.set(id, line);
    reply.tool({ id, ...line });
  };
  // Models reuse call ids from one step to the next.
  const lineId = (id) => `${step}:${id}`;

  const known = modelInfo(model)?.supported_parameters;
  if (
    providerOf(provider) === "openrouter" &&
    Array.isArray(known) &&
    !known.includes("tools")
  )
    reply.note(
      "This model cannot open or change files. Pick another one in Models.",
    );

  const system = { role: "system", content: systemPrompt(mode) };
  const result = await runAgent({
    messages: [system, ...agentUiMessages(session, content)],
    mode,
    signal,
    maxSteps: state.settings.maxSteps,
    budget: () => {
      const limit = state.settings.spendLimit;
      return !limit || (agentUiSession(reply)?.cost ?? 0) < limit;
    },
    call: async ({ messages, tools, onDelta }) => {
      asking = callModel({
        messages,
        tools,
        provider,
        signal,
        onText: onDelta,
        onReasoning: (delta) => reply.reasoning(delta),
        chat: session?.id,
      }).catch((error) => {
        cost += error.cost || 0;
        throw error;
      });
      const answer = await asking;
      cost += answer.cost;
      model = answer.model;
      if (answer.dropped && !shortened) {
        shortened = true;
        reply.note("Older messages were left out to fit the model.");
      }
      return answer;
    },
    policy: (_name, risk) =>
      mode === "plan" && risk !== "read"
        ? "off"
        : (state.settings.toolPolicy[risk] ?? "ask"),
    approve: async ({ id, name, args, preview }) => {
      show(lineId(id), { detail: "Waiting for your answer" });
      const answer = await approvalSheet({ name, args, preview, signal });
      show(lineId(id), { detail: "" });
      return answer;
    },
    env: {
      baseline: state.files,
      get writesAllowed() {
        return mode === "agent" && (mayWrite || state.settings.writes);
      },
      getFiles: () => state.files,
      setFiles: (next, { tool, paths }) => {
        if (!point) {
          snapshot(label);
          point = state.checkpoints.at(-1)?.id;
          start = state.files;
        }
        for (const path of paths) {
          // Not as this run left it: the person was here, so Undo has to ask.
          const known = marks.get(path) ?? changesMark(path, start);
          const isOurs = known === changesMark(path);
          marks.set(path, isOurs ? changesMark(path, next) : "edited");
        }
        if (tool === "rename_file") {
          const [from, to] = paths;
          const active = state.active === from ? to : state.active;
          wsKeepPreview(from, to, () => setFiles(next, { active }));
        } else setFiles(next);
        reply.changed({ point, files: [...marks] });
      },
      runCode,
      checkFile,
      searchRegex: wsSearchRegex,
      askUser: async (question) =>
        (await agentUiAskPerson(question, signal)) ??
        "The person closed the question without an answer. Do what seems best and say what you assumed.",
    },
    onEvent: (event) => {
      if (event.type === "step") {
        step = event.step;
        if (said) said = `${said.trimEnd()}\n\n`;
      } else if (event.type === "text") {
        said += event.delta;
        reply.text(event.delta);
      } else if (event.name === "finish") {
        // The summary is the answer itself.
      } else if (event.type === "tool-start") {
        const title = agentUiTitle(event.name, event.args);
        show(lineId(event.id), { title, state: "running", detail: "" });
      } else if (event.type === "denied") {
        const detail = event.reason || "You said no.";
        show(lineId(event.id), { state: "denied", detail });
      } else if (event.type === "tool-end") {
        if (lines.get(lineId(event.id)).state === "denied") return;
        show(lineId(event.id), {
          state: event.ok ? "done" : "failed",
          detail: event.result.replace(/^Error: /, ""),
        });
      }
    },
  });

  const { reason, changed, error } = result;
  // Stop does not wait for the request, but what it cost comes with its end.
  if (reason === "stopped") await asking?.catch(() => {});
  const more = changesMoreRoom(model);
  const tools = [...lines.values()].map((line) => ({
    ...line,
    detail: line.detail.slice(0, 300),
  }));
  const paid = { cost: Number(cost.toFixed(10)), counted: true };
  if (reason === "error") reply.fail(error.message, said, { ...paid, model });
  else
    reply.finish({
      ...paid,
      text: reason === "stopped" ? said : agentUiEnding(result, more),
      model,
      stopped: reason === "stopped",
      tools,
    });
  if (changed.length)
    agentUiTellChanges(reply.sessionId, {
      point,
      files: [...marks].filter(([path]) => changed.includes(path)),
    });
  if (reason === "cut" && more)
    chatNotice(
      reply.sessionId,
      "A longer limit lets it finish what it was writing.",
      {
        attempt: true,
        buttons: [
          {
            label: "Raise the limit and go on",
            run: () =>
              changesRaise(() =>
                sendPrompt("Go on where you stopped.", {
                  mode,
                  items: [],
                  images: [],
                }),
              ),
          },
        ],
      },
    );
  buzz(15);
  return { reason, changed };
}
