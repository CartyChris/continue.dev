import { parseToolArgs, previewTool, runTool } from "./tools.mjs";
import { toolRisk, toolsFor } from "./tools.mjs";

// The agent loop. What may run is decided only by the mode, the policy and
// the person's answer, never by anything the model says.

const AGENT_MAX_REPEATS = 3;
const AGENT_LAST_WORD =
  "The step limit is reached, so no more tools can be used. Say briefly what was done and what is left.";
const AGENT_EVENTS = {
  done: "done",
  limit: "limit",
  budget: "limit",
  cut: "limit",
  stuck: "stopped",
  stopped: "stopped",
  error: "error",
};
const agentAborted = Symbol("aborted");

/** The promise's value, or agentAborted as soon as the signal fires. */
async function agentRace(work, signal) {
  if (!signal) return work();
  if (signal.aborted) return agentAborted;
  let stop;
  const aborted = new Promise((resolve) => {
    stop = () => resolve(agentAborted);
    signal.addEventListener("abort", stop);
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** The model's calls as valid history: text fields, and ids all different. */
function agentCalls(toolCalls, step) {
  const ids = new Set();
  return (toolCalls ?? []).map((call, i) => {
    let id = call?.id;
    if (typeof id !== "string" || !id || ids.has(id)) id = `call_${step}_${i}`;
    while (ids.has(id)) id += "_";
    ids.add(id);
    const args = call?.function?.arguments ?? "";
    return {
      id,
      type: "function",
      function: {
        name: String(call?.function?.name ?? ""),
        arguments: typeof args === "string" ? args : JSON.stringify(args),
      },
    };
  });
}

const agentSamePreview = (a, b) =>
  !b.error &&
  a.title === b.title &&
  a.before === b.before &&
  a.after === b.after;

/**
 * Runs the model and its tools until it is done or something stops it.
 * Never rejects. Resolves to { messages, reason, text, steps, changed, error }:
 * reason is "done" | "limit" | "budget" | "cut" | "stuck" | "stopped" |
 * "error" and changed lists the paths that differ from the start. onDelta
 * takes text.
 */
export async function runAgent(opts) {
  const { mode, call, env, policy, approve, onEvent } = opts;
  const { maxSteps = 24, signal, budget, fit } = opts;
  const messages = [...opts.messages];
  const always = new Set();
  const touched = new Set();
  let start = {};
  let steps = 0;
  let text = "";
  let repeated = { key: "", count: 0 };

  const emit = (event) => {
    try {
      onEvent?.(event);
    } catch {
      // A broken listener must not end the run.
    }
  };
  const end = (reason, error) => {
    let files = start;
    try {
      files = env.getFiles();
    } catch {
      // Keep the start: nothing better is known.
    }
    const read = (from, path) =>
      Object.hasOwn(from, path) ? from[path] : undefined;
    const changed = [...touched]
      .filter((path) => read(files, path) !== read(start, path))
      .sort();
    const result = { messages, reason, text, steps, changed };
    if (error !== undefined) result.error = error;
    emit({ type: AGENT_EVENTS[reason], reason, text, error });
    return result;
  };

  /** One model call; its text is in the history when this returns. */
  const ask = async (tools, extra = []) => {
    const fitted = fit ? fit(messages) : messages;
    let streamed = "";
    let open = true;
    const onDelta = (delta) => {
      if (!open || !delta) return;
      streamed += delta;
      emit({ type: "text", delta });
    };
    const request = {
      messages: [...(fitted.messages ?? fitted), ...extra],
      tools,
      onDelta,
    };
    let reply;
    try {
      reply = await agentRace(() => call(request), signal);
      if (!reply) throw new Error("The model gave no reply.");
    } catch (error) {
      reply = { error };
    }
    open = false;
    const aborted = reply === agentAborted || signal?.aborted;
    const content = reply.text || streamed;
    if (content) text = content;
    if (content && !streamed) emit({ type: "text", delta: content });
    // The last call of a cut answer has lost its end, and maybe its sense.
    const cut = reply.finishReason === "length";
    const isUnusable = aborted || reply.error || cut || !tools.length;
    const calls = isUnusable ? [] : agentCalls(reply.toolCalls, steps);
    if (calls.length)
      messages.push({ role: "assistant", content, tool_calls: calls });
    else if (content) messages.push({ role: "assistant", content });
    return { aborted, error: reply.error, cut, calls };
  };

  /** The policy, then the person. "" to go ahead, else why not. */
  const refuse = async (id, name, args, risk) => {
    if (risk === "talk") return "";
    let rule = "ask";
    try {
      rule = policy ? policy(name, risk) : risk === "read" ? "auto" : "ask";
    } catch {
      // Ask.
    }
    if (rule === "off") return `Error: ${name} is turned off.`;
    if (risk === "write" && !env.writesAllowed) return ""; // runTool refuses.
    if (rule === "auto" || always.has(name)) return "";
    const preview = previewTool(name, args, env.getFiles());
    if (preview.error) return `Error: ${preview.error}`;
    let answer;
    try {
      answer = await agentRace(
        () => approve({ id, name, args, risk, preview }),
        signal,
      );
    } catch {
      answer = "deny";
    }
    if (signal?.aborted) answer = { deny: "The run was stopped." };
    if (answer !== "allow" && answer !== "always") {
      const reason = String(answer?.deny ?? "");
      emit({ type: "denied", id, name, args, reason });
      return `Error: The person denied this call.${reason && ` Reason: ${reason}`} Do not repeat it unchanged.`;
    }
    if (!agentSamePreview(preview, previewTool(name, args, env.getFiles())))
      return "Error: The file changed while waiting for approval. Nothing was done. Read it again.";
    if (answer === "always") always.add(name);
    return "";
  };

  const perform = async (id, name, args) => {
    const risk = toolRisk(name);
    const refusal = await refuse(id, name, args, risk);
    if (refusal) return refusal;
    if (risk !== "write") {
      const result = await agentRace(() => runTool(name, args, env), signal);
      return result === agentAborted ? "Error: The run was stopped." : result;
    }
    const result = await runTool(name, args, {
      baseline: env.baseline,
      writesAllowed: env.writesAllowed,
      getFiles: () => env.getFiles(),
      setFiles: async (next, info) => {
        await env.setFiles(next, info);
        for (const path of info.paths) touched.add(path);
      },
    });
    return result;
  };

  /** Runs one call; returns why the run must end, or "". */
  const handle = async ({ id, function: fn }, allowed) => {
    const { name } = fn;
    const parsed = parseToolArgs(name, fn.arguments);
    const args = parsed.args ?? {};
    emit({ type: "tool-start", id, name, args });
    let result;
    try {
      if (parsed.error) result = `Error: ${parsed.error}`;
      else if (!allowed.has(name))
        result = `Error: ${name} is not available in this mode.`;
      else result = await perform(id, name, args);
    } catch (error) {
      result = `Error: ${error?.message ?? error}`;
    }
    messages.push({ role: "tool", tool_call_id: id, content: result });
    const ok = !result.startsWith("Error: ");
    emit({ type: "tool-end", id, name, args, ok, result });
    if (signal?.aborted) return "stopped";
    if (ok) {
      repeated = { key: "", count: 0 };
      if (name !== "finish") return "";
      text = args.summary;
      return "done";
    }
    const key = `${name} ${parsed.error ? fn.arguments : JSON.stringify(args)}`;
    repeated = { key, count: repeated.key === key ? repeated.count + 1 : 1 };
    return repeated.count >= AGENT_MAX_REPEATS ? "stuck" : "";
  };

  try {
    start = env.getFiles();
    const tools = toolsFor(mode);
    const allowed = new Set(tools.map((tool) => tool.function.name));
    for (;;) {
      if (signal?.aborted) return end("stopped");
      if (budget && !budget()) return end("budget");
      const last = steps >= maxSteps;
      if (!last) emit({ type: "step", step: ++steps });
      const { aborted, error, cut, calls } = last
        ? await ask([], [{ role: "user", content: AGENT_LAST_WORD }])
        : await ask(tools);
      if (aborted) return end("stopped");
      if (error) return end("error", error);
      if (last) return end("limit");
      if (cut) return end("cut");
      if (!calls.length) return end("done");
      let reason = "";
      for (const item of calls) {
        if (!reason) reason = await handle(item, allowed);
        else
          messages.push({
            role: "tool",
            tool_call_id: item.id,
            content: "Not run: the run had already ended.",
          });
      }
      if (reason) return end(reason);
    }
  } catch (error) {
    return end("error", error);
  }
}
