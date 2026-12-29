// Builds request bodies and keeps conversations inside a token budget.

export function estimateTokens(text) {
  if (Array.isArray(text)) {
    return text.reduce(
      (sum, part) =>
        sum + (part?.type === "image_url" ? 1000 : estimateTokens(part?.text)),
      0,
    );
  }
  let tokens = 0;
  for (const char of String(text ?? "")) {
    const code = char.codePointAt(0);
    if (code < 0x80) tokens += 0.25;
    else if (
      (code >= 0x1100 && code <= 0x11ff) ||
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0x20000 && code <= 0x3ffff)
    )
      tokens += 1;
    else tokens += 0.5;
  }
  return Math.ceil(tokens);
}

export function messageTokens(messages) {
  let total = 0;
  for (const message of messages) {
    total += 4 + estimateTokens(message.content);
    for (const call of message.tool_calls || [])
      total +=
        estimateTokens(call.id) +
        estimateTokens(call.function?.name) +
        estimateTokens(call.function?.arguments);
  }
  return total;
}

export function resolveModel({ provider, model, localModel }) {
  const id = String(model || "");
  const isLocal = id.startsWith("local/");
  if (provider === "openrouter") return id && !isLocal ? id : "openrouter/auto";
  if (provider !== "ollama") return null;
  // A local model asked for by name (a fallback, say) beats the usual one.
  if (isLocal && id !== "local/ollama" && id.length > 6) return id.slice(6);
  return localModel || null;
}

function requestNumber_(value) {
  if (value === "" || value === null || value === undefined) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** How long an answer may be: never more than the model can write. */
export function answerLimit(maxTokens, modelInfo) {
  const own = modelInfo?.top_provider?.max_completion_tokens;
  const context = modelInfo?.context_length;
  return Math.max(
    1,
    Math.min(
      maxTokens,
      own > 0 ? own : Infinity,
      context > 0 ? Math.floor(context / 2) : Infinity,
    ),
  );
}

export function buildRequest({
  provider,
  model,
  messages,
  settings,
  modelInfo,
  tools,
  stream,
}) {
  const openrouter = provider === "openrouter";
  const known = openrouter ? modelInfo?.supported_parameters : null;
  const allows = (name) =>
    Array.isArray(known) ? known.includes(name) : name !== "reasoning";
  const maxTokens = requestNumber_(settings.maxTokens);
  const body = {
    model,
    messages,
    stream: !!stream,
    max_tokens: answerLimit(maxTokens > 0 ? maxTokens : 2048, modelInfo),
  };
  const set = (name, value) => {
    if (value !== undefined) body[name] = value;
  };
  set("temperature", requestNumber_(settings.temperature));
  set("top_p", requestNumber_(settings.topP));
  if (allows("top_k")) set("top_k", requestNumber_(settings.topK));
  if (allows("seed")) set("seed", requestNumber_(settings.seed) || undefined);
  const effort = settings.reasoning;
  if (allows("reasoning") && effort && effort !== "off")
    body.reasoning = { effort: effort === "maximum" ? "high" : effort };
  if (tools?.length && allows("tools")) {
    body.tools = tools;
    body.tool_choice = "auto";
  }
  if (stream) body.stream_options = { include_usage: true };
  if (openrouter) body.usage = { include: true };
  return body;
}

// Removes tool calls without all their results, and results without a call.
function requestPairTools_(messages) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "tool") continue; // not taken by a call below
    if (!message.tool_calls?.length) {
      out.push(message);
      continue;
    }
    const wanted = new Set(message.tool_calls.map((call) => call.id));
    const results = [];
    while (messages[i + 1]?.role === "tool") {
      const result = messages[++i];
      if (wanted.delete(result.tool_call_id)) results.push(result);
    }
    if (!wanted.size) out.push(message, ...results);
  }
  return out;
}

function requestShorten_(text, keep) {
  let start = Math.ceil(keep / 2);
  let end = text.length - Math.floor(keep / 2);
  // Never cut a surrogate pair in half.
  if (/[\uDC00-\uDFFF]/.test(text[start] || "")) start--;
  if (/[\uDC00-\uDFFF]/.test(text[end] || "")) end++;
  return `${text.slice(0, start)}\n[... ${end - start} characters left out ...]\n${text.slice(end)}`;
}

// Shortens the longest tool results and user texts, longest first, until the
// messages fit or every text is down to its minimum.
function requestShrink_(messages, budgetTokens) {
  const minimum = 200;
  const out = messages.slice();
  const texts = [];
  const addText = (text, write) => {
    if (typeof text === "string" && text.length > minimum + 60)
      texts.push({
        text,
        write,
        keep: text.length,
        size: estimateTokens(text),
      });
  };
  out.forEach((message, i) => {
    if (message.role !== "tool" && message.role !== "user") return;
    if (Array.isArray(message.content)) {
      const content = message.content.slice();
      out[i] = { ...message, content };
      content.forEach((part, p) =>
        addText(part?.text, (text) => (content[p] = { ...part, text })),
      );
    } else {
      addText(message.content, (content) => (out[i] = { ...message, content }));
    }
  });
  let tokens = messageTokens(out);
  while (tokens > budgetTokens) {
    let longest = null;
    for (const t of texts)
      if (t.keep > minimum && t.keep > (longest?.keep ?? 0)) longest = t;
    if (!longest) break;
    const { text, keep, size } = longest;
    const surplus = Math.ceil((tokens - budgetTokens) * (keep / size)) + 60;
    longest.keep = Math.max(minimum, keep >> 1, keep - surplus);
    const shorter = requestShorten_(text, longest.keep);
    longest.write(shorter);
    longest.size = estimateTokens(shorter);
    tokens += longest.size - size;
  }
  return out;
}

export function fitMessages(messages, budgetTokens) {
  const isSystem = (m) => m.role === "system" || m.role === "developer";
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const past = requestPairTools_(messages.slice(0, Math.max(0, lastUser)));
  const all = [...past, ...messages.slice(Math.max(0, lastUser))];
  let kept = all;
  let tokens = messageTokens(all);
  if (tokens > budgetTokens && lastUser > 0) {
    // Cutting only in front of a user message keeps tool exchanges whole.
    let running = tokens;
    let cut = 0;
    for (let i = 0; i <= past.length; i++) {
      if (all[i].role === "user") {
        cut = i;
        if (running <= budgetTokens) break;
      }
      if (!isSystem(all[i])) running -= messageTokens([all[i]]);
    }
    kept = all.filter((m, i) => i >= cut || isSystem(m));
  }
  kept = requestShrink_(kept, budgetTokens);
  tokens = messageTokens(kept);
  return { messages: kept, dropped: messages.length - kept.length, tokens };
}

export function costOf(usage, modelInfo) {
  if (Number.isFinite(usage?.cost)) return usage.cost;
  // OpenRouter uses negative prices for "depends on the routed model".
  const price = (value) => Math.max(0, Number(value) || 0);
  const pricing = modelInfo?.pricing;
  return (
    (usage?.prompt_tokens || 0) * price(pricing?.prompt) +
    (usage?.completion_tokens || 0) * price(pricing?.completion)
  );
}
