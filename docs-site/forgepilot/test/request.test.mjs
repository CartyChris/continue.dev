import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRequest,
  costOf,
  estimateTokens,
  fitMessages,
  messageTokens,
  resolveModel,
} from "../src/core/request.mjs";

test("estimateTokens", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens("a".repeat(400)), 100);
  assert.equal(estimateTokens("漢字かな한글"), 6);
  assert.equal(estimateTokens("éééé"), 2);
  assert.equal(
    estimateTokens([
      { type: "text", text: "abcd" },
      { type: "image_url", image_url: { url: "data:" + "x".repeat(9999) } },
    ]),
    1001,
  );
});

test("messageTokens counts overhead and tool calls", () => {
  assert.equal(messageTokens([{ role: "user", content: "abcd" }]), 5);
  const call = {
    id: "a",
    function: { name: "read", arguments: "x".repeat(40) },
  };
  assert.ok(
    messageTokens([{ role: "assistant", content: null, tool_calls: [call] }]) >=
      15,
  );
});

test("resolveModel never crosses providers", () => {
  const r = (provider, model, localModel) =>
    resolveModel({ provider, model, localModel, models: [] });
  assert.equal(r("openrouter", "openai/gpt-x"), "openai/gpt-x");
  assert.equal(r("openrouter", "local/llama3"), "openrouter/auto");
  assert.equal(r("openrouter", ""), "openrouter/auto");
  assert.equal(r("ollama", "openai/gpt-x", "qwen3:8b"), "qwen3:8b");
  assert.equal(r("ollama", "local/llama3", ""), "llama3");
  assert.equal(r("ollama", "local/ollama"), null);
  assert.equal(r("ollama", "openai/gpt-x"), null);
  assert.equal(r("ollama", "local/"), null);
});

const settings = {
  temperature: 0.4,
  topP: 0.9,
  topK: 40,
  maxTokens: 2048,
  contextSize: 128000,
  seed: 7,
  reasoning: "medium",
};
const tools = [{ type: "function", function: { name: "f" } }];
const build = (over) =>
  buildRequest({
    provider: "openrouter",
    model: "m",
    messages: [],
    settings,
    ...over,
  });

test("known models get only what they support", () => {
  const plain = build({ modelInfo: { supported_parameters: [] }, tools });
  assert.deepEqual(plain, {
    model: "m",
    messages: [],
    stream: false,
    max_tokens: 2048,
    temperature: 0.4,
    top_p: 0.9,
    usage: { include: true },
  });
  const full = build({
    modelInfo: {
      supported_parameters: ["top_k", "seed", "reasoning", "tools"],
    },
    tools,
    stream: true,
  });
  assert.equal(full.top_k, 40);
  assert.equal(full.seed, 7);
  assert.deepEqual(full.reasoning, { effort: "medium" });
  assert.deepEqual(full.tools, tools);
  assert.equal(full.tool_choice, "auto");
  assert.equal(full.stream, true);
  assert.deepEqual(full.stream_options, { include_usage: true });
  assert.deepEqual(full.usage, { include: true });
});

test("the answer limit stays within what the model can do", () => {
  const limit = (modelInfo) =>
    build({ modelInfo, settings: { ...settings, maxTokens: 8192 } }).max_tokens;
  assert.equal(limit(undefined), 8192);
  assert.equal(limit({ context_length: 200000 }), 8192);
  assert.equal(limit({ context_length: 8001 }), 4000);
  const top_provider = { max_completion_tokens: 3000 };
  assert.equal(limit({ context_length: 200000, top_provider }), 3000);
  assert.equal(limit({ top_provider: { max_completion_tokens: null } }), 8192);
  assert.equal(limit({ top_provider: { max_completion_tokens: "x" } }), 8192);
});

test("unknown models get everything but reasoning", () => {
  const body = build({ tools });
  assert.equal(body.top_k, 40);
  assert.equal(body.seed, 7);
  assert.ok(body.tools);
  assert.ok(!("reasoning" in body));
});

test("reasoning, seed and NaN rules", () => {
  const modelInfo = { supported_parameters: ["reasoning", "seed", "top_k"] };
  const withSettings = (s) =>
    build({ modelInfo, settings: { ...settings, ...s } });
  assert.deepEqual(withSettings({ reasoning: "maximum" }).reasoning, {
    effort: "high",
  });
  assert.ok(!("reasoning" in withSettings({ reasoning: "off" })));
  assert.ok(!("seed" in withSettings({ seed: 0 })));
  const bad = withSettings({
    temperature: NaN,
    topP: "",
    topK: "x",
    seed: NaN,
    maxTokens: NaN,
  });
  for (const key of ["temperature", "top_p", "top_k", "seed"])
    assert.ok(!(key in bad), key);
  assert.equal(bad.max_tokens, 2048);
  assert.equal(withSettings({ temperature: "0" }).temperature, 0);
});

test("ollama gets no reasoning, usage or context size", () => {
  const body = build({
    provider: "ollama",
    modelInfo: { supported_parameters: ["reasoning"] },
    stream: true,
    tools: [],
  });
  for (const key of ["reasoning", "usage", "tools", "tool_choice"])
    assert.ok(!(key in body), key);
  assert.ok(!JSON.stringify(body).includes("128000"));
  assert.deepEqual(body.stream_options, { include_usage: true });
});

const sys = { role: "system", content: "rules" };
const user = (content) => ({ role: "user", content });
const bot = (content) => ({ role: "assistant", content });
const calls = (...ids) => ({
  role: "assistant",
  content: "",
  tool_calls: ids.map((id) => ({
    id,
    type: "function",
    function: { name: "f", arguments: "{}" },
  })),
});
const tool = (id, content) => ({ role: "tool", tool_call_id: id, content });

test("fitMessages keeps everything that fits", () => {
  const input = [
    sys,
    user("a"),
    calls("1"),
    tool("1", "r"),
    bot("b"),
    user("c"),
  ];
  const out = fitMessages(input, 10000);
  assert.deepEqual(out.messages, input);
  assert.equal(out.dropped, 0);
  assert.equal(out.tokens, messageTokens(input));
});

test("fitMessages drops the oldest whole turns", () => {
  const big = "x".repeat(400);
  const input = [
    sys,
    user(big),
    calls("1"),
    tool("1", big),
    bot(big),
    user("second"),
    bot("ok"),
    user("third"),
    calls("2"),
    tool("2", "r"),
  ];
  const copy = structuredClone(input);
  const out = fitMessages(input, 60);
  assert.deepEqual(out.messages, [sys, ...input.slice(5)]);
  assert.equal(out.dropped, 4);
  assert.deepEqual(input, copy);
});

test("fitMessages removes half tool exchanges from the past", () => {
  const input = [
    user("a"),
    calls("1", "2"),
    tool("1", "r"),
    tool("9", "orphan"),
    bot("b"),
    tool("3", "orphan"),
    user("c"),
  ];
  const out = fitMessages(input, 10000);
  assert.deepEqual(out.messages, [user("a"), bot("b"), user("c")]);
  assert.equal(out.dropped, 4);
});

test("fitMessages shortens the middle when nothing is left to drop", () => {
  const long = "A" + "x".repeat(40000) + "Z";
  const input = [
    sys,
    user("question"),
    calls("1", "2"),
    tool("1", long),
    tool("2", "small"),
  ];
  const copy = structuredClone(input);
  const out = fitMessages(input, 1000);
  assert.ok(out.tokens <= 1000, String(out.tokens));
  assert.ok(out.tokens > 400, String(out.tokens));
  assert.equal(out.tokens, messageTokens(out.messages));
  assert.equal(out.messages.length, 5);
  const text = out.messages[3].content;
  assert.ok(text.startsWith("Ax") && text.endsWith("xZ"));
  const left = Number(
    text.match(/\n\[\.\.\. (\d+) characters left out \.\.\.\]\n/)[1],
  );
  assert.equal(text.replace(/\n\[.*\]\n/, "").length + left, long.length);
  assert.equal(out.messages[4].content, "small");
  assert.deepEqual(input, copy);
});

test("fitMessages shortens text parts and keeps images", () => {
  const image = { type: "image_url", image_url: { url: "data:x" } };
  const input = [user([{ type: "text", text: "😀".repeat(9000) }, image])];
  const out = fitMessages(input, 1500);
  assert.ok(out.tokens <= 1500);
  assert.deepEqual(out.messages[0].content[1], image);
  assert.ok(out.messages[0].content[0].text.isWellFormed());
  assert.equal(input[0].content[0].text.length, 18000);
});

test("fitMessages ends even when the budget is impossible", () => {
  const input = [{ role: "system", content: "x".repeat(4000) }, user("hi")];
  const out = fitMessages(input, 10);
  assert.deepEqual(out.messages, input);
  assert.ok(out.tokens > 10);
  assert.deepEqual(fitMessages([], 10), {
    messages: [],
    dropped: 0,
    tokens: 0,
  });
});

test("fitMessages invariants over many random conversations", () => {
  let seed = 1;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 300; i++) {
    const input = [sys];
    for (let t = 0; t <= rnd(6); t++) {
      input.push(user("u".repeat(rnd(900))));
      for (let s = 0; s < rnd(3); s++)
        input.push(
          calls(`${t}.${s}`),
          tool(`${t}.${s}`, "r".repeat(rnd(3000))),
        );
      if (rnd(2)) input.push(bot("b".repeat(rnd(900))));
    }
    const out = fitMessages(input, 100 + rnd(1500));
    const rest = out.messages.filter((m) => m.role !== "system");
    assert.equal(rest[0].role, "user");
    assert.equal(out.messages.length + out.dropped, input.length);
    const asked = rest.flatMap((m) => (m.tool_calls || []).map((c) => c.id));
    const answered = rest
      .filter((m) => m.role === "tool")
      .map((m) => m.tool_call_id);
    assert.deepEqual(asked, answered);
    const last = input.findLastIndex((m) => m.role === "user");
    assert.ok(rest.length >= input.length - last);
  }
});

test("costOf", () => {
  const info = { pricing: { prompt: "0.000001", completion: "0.000002" } };
  const usage = { prompt_tokens: 1000, completion_tokens: 500 };
  assert.equal(costOf({ ...usage, cost: 0 }, info), 0);
  assert.equal(costOf({ cost: 0.5 }), 0.5);
  assert.ok(Math.abs(costOf(usage, info) - 0.002) < 1e-12);
  assert.equal(
    costOf(usage, { pricing: { prompt: "-1", completion: "-1" } }),
    0,
  );
  assert.equal(costOf(usage), 0);
  assert.equal(costOf(null, info), 0);
});
