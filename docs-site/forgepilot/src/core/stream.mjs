// Reads answers from OpenAI-compatible servers (SSE), Ollama (NDJSON) and
// plain JSON bodies into one result shape.

function streamState_() {
  return {
    text: "",
    reasoning: "",
    calls: [],
    usage: null,
    finishReason: null,
    error: null,
    skipped: 0,
  };
}

function streamErrorText_(error) {
  if (typeof error === "string") return error;
  if (typeof error?.message === "string" && error.message) return error.message;
  return error?.code ? `Error ${error.code}` : "Unknown provider error";
}

function streamContent_(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("");
}

function streamToolCall_(state, part) {
  const { calls } = state;
  const fn = part.function || {};
  let call;
  if (Number.isInteger(part.index)) {
    call = calls.find((c) => c.index === part.index);
  } else {
    if (part.id) call = calls.find((c) => c.id === part.id);
    if (!call && !fn.name) call = calls.at(-1);
  }
  if (!call) {
    if (!Number.isInteger(part.index) && !fn.name) return null;
    call = { index: part.index, id: "", name: "", args: "" };
    calls.push(call);
  }
  if (!call.id && part.id) call.id = String(part.id);
  if (!call.name && fn.name) call.name = String(fn.name);
  const raw = fn.arguments ?? "";
  const delta = typeof raw === "string" ? raw : JSON.stringify(raw);
  call.args += delta;
  return { type: "tool", delta };
}

// Adds one parsed JSON body to the state and returns its events.
function streamAbsorb_(state, json) {
  const events = [];
  if (!json || typeof json !== "object") return events;
  if (json.error) state.error ??= streamErrorText_(json.error);
  if (json.usage) {
    state.usage = json.usage;
  } else if (json.done && Number.isFinite(json.eval_count)) {
    const prompt = json.prompt_eval_count || 0;
    state.usage = {
      prompt_tokens: prompt,
      completion_tokens: json.eval_count,
      total_tokens: prompt + json.eval_count,
    };
  }
  const choice = Array.isArray(json.choices)
    ? json.choices.find((c) => c && (c.index ?? 0) === 0)
    : null;
  if (choice?.error) state.error ??= streamErrorText_(choice.error);
  const finish = choice?.finish_reason ?? json.done_reason;
  if (finish) state.finishReason = finish;

  const message = choice ? (choice.delta ?? choice.message) : json.message;
  if (!message || typeof message !== "object") return events;
  // Some servers close a stream by repeating the whole message.
  const whole = !!choice && !choice.delta;
  const add = (type, value) => {
    const seen = state[type];
    const delta =
      whole && value.startsWith(seen) ? value.slice(seen.length) : value;
    if (!delta) return;
    state[type] += delta;
    events.push({ type, delta });
  };
  const reasoning = [
    message.reasoning,
    message.reasoning_content,
    message.thinking,
  ].find((r) => typeof r === "string" && r);
  add("reasoning", reasoning || "");
  add("text", streamContent_(message.content));
  if (Array.isArray(message.tool_calls) && !(whole && state.calls.length)) {
    for (const part of message.tool_calls) {
      const event = part && streamToolCall_(state, part);
      if (event) events.push(event);
    }
  }
  return events;
}

function streamResult_(state) {
  const { calls, ...rest } = state;
  const ids = new Set(calls.map((c) => c.id));
  const toolCalls = calls.map((call, i) => {
    let id = call.id;
    for (let n = i + 1; !id; n++) if (!ids.has(`call_${n}`)) id = `call_${n}`;
    ids.add(id);
    return {
      id,
      type: "function",
      function: { name: call.name, arguments: call.args },
    };
  });
  return { ...rest, toolCalls: toolCalls.length ? toolCalls : null };
}

function streamJson_(text) {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

export function createStreamParser() {
  const state = streamState_();
  let buffer = "";
  let pending = []; // data lines of an event whose JSON is not complete yet

  const drop = () => {
    if (pending.length) state.skipped++;
    pending = [];
  };
  const readLine = (raw) => {
    const line = raw.replace(/^\uFEFF/, "").replace(/\r$/, "");
    if (!line.trim()) {
      drop();
      return [];
    }
    if (/^\s*\{/.test(line)) {
      const json = streamJson_(line);
      if (!json) state.skipped++;
      return streamAbsorb_(state, json?.value);
    }
    if (!line.startsWith("data:")) return [];
    const data = line.slice(5).replace(/^ /, "");
    if (data.trim() === "[DONE]") {
      drop();
      return [];
    }
    pending.push(data);
    let json = streamJson_(pending.join("\n"));
    if (!json && pending.length > 1) {
      // A server that leaves out blank lines: do not let one broken event
      // swallow the complete one after it.
      const own = streamJson_(data);
      if (own?.value?.choices || own?.value?.error) {
        state.skipped++;
        json = own;
      }
    }
    if (!json) return [];
    pending = [];
    return streamAbsorb_(state, json.value);
  };

  return {
    push(textChunk) {
      const lines = (buffer + textChunk).split("\n");
      buffer = lines.pop();
      return lines.flatMap(readLine);
    },
    end() {
      const events = readLine(buffer);
      buffer = "";
      drop();
      return events;
    },
    get result() {
      return streamResult_(state);
    },
  };
}

export function parseCompletion(json) {
  const state = streamState_();
  if (!json || typeof json !== "object")
    state.error = "The provider sent an answer that could not be read.";
  streamAbsorb_(state, json);
  return streamResult_(state);
}

function streamHideKeys_(text) {
  return text
    .replace(/(?<![a-z])sk-[\w*-]+(?:\.+[\w*-]+)*/gi, "[hidden]")
    .replace(/\bBearer[\s:=]+\S+/gi, "[hidden]")
    .replace(/\b(?=\w*\d)\w{32,}/g, "[hidden]");
}

function streamProviderMessage_(bodyText) {
  const text = String(bodyText ?? "").trim();
  if (text.startsWith("<")) return ""; // an HTML error page
  const json = streamJson_(text)?.value;
  let message = text;
  if (json && typeof json === "object") {
    message = [json.error?.message, json.error, json.message, json.detail].find(
      (m) => typeof m === "string",
    );
  }
  // Hide keys before trimming, so that a cut never leaves half a key.
  return streamHideKeys_(message || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function describeHttpError(status, bodyText, provider) {
  const names = { openrouter: "OpenRouter", ollama: "Ollama" };
  const name = Object.hasOwn(names, provider)
    ? names[provider]
    : provider || "The provider";
  const local = provider === "ollama";
  const message = streamProviderMessage_(bodyText);
  let advice;
  if (status === 401 || status === 403) {
    advice = `${name} refused the request. Check your API key.`;
    if (local)
      advice = `${name} refused the request. Allow this page in OLLAMA_ORIGINS, or check the key if your server needs one.`;
  } else if (status === 402) {
    advice = `${name} says you are out of credits. Add credits or pick a free model.`;
  } else if (status === 404) {
    advice = `${name} does not have this model. Pick another model.`;
    if (local) {
      const model = message.match(/model ["']([\w.:/-]+)["']/)?.[1];
      advice = `${name} does not have this model. Run \`ollama pull ${model || "<model>"}\`, then try again.`;
    }
  } else if (status === 408) {
    advice = `${name} took too long to answer. Try again.`;
  } else if (status === 429) {
    advice = `${name} is limiting requests. Wait a moment, then try again.`;
  } else if (status >= 500) {
    advice = `${name} has a problem (${status}). Try again soon or pick another model.`;
  } else {
    advice = `${name} rejected the request (${status}). Check the model and settings.`;
  }
  return message ? `${advice} It said: ${message}` : advice;
}

export function isRetryable(status) {
  return status === 408 || status === 429 || (status >= 500 && status < 600);
}

export function retryDelay(attempt, retryAfterHeader, random = Math.random) {
  const cap = 20000;
  const header = String(retryAfterHeader ?? "").trim();
  let wait = NaN;
  if (/^\d+(\.\d+)?$/.test(header)) wait = Number(header) * 1000;
  else if (/^[a-z]{3}/i.test(header)) wait = Date.parse(header) - Date.now();
  if (Number.isFinite(wait)) return Math.min(cap, Math.max(0, wait));
  const base = Math.min(cap, 1000 * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.5 + random() / 2));
}
