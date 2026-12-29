import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createStreamParser,
  describeHttpError,
  isRetryable,
  parseCompletion,
  retryDelay,
} from "../src/core/stream.mjs";

const sse = (...objects) =>
  objects.map((o) => `data: ${JSON.stringify(o)}\n\n`).join("");
const delta = (d, extra = {}) => ({
  choices: [{ index: 0, delta: d, ...extra }],
});
const run = (text, size = text.length) => {
  const parser = createStreamParser();
  const events = [];
  for (let i = 0; i < text.length; i += size)
    events.push(...parser.push(text.slice(i, i + size)));
  events.push(...parser.end());
  return { events, result: parser.result };
};

test("text, reasoning, usage and finish reason, split at every size", () => {
  const body =
    ": OPENROUTER PROCESSING\r\n\r\n" +
    sse(
      delta({ reasoning: "hm" }),
      delta({ reasoning_content: "m" }),
      delta({ content: "Hé" }),
      delta({ content: [{ type: "text", text: "llo" }] }),
      delta({}, { finish_reason: "stop" }),
      { choices: [], usage: { prompt_tokens: 3 } },
    ).replaceAll("\n", "\r\n") +
    "data: [DONE]\r\n\r\n";
  for (let size = 1; size <= body.length; size++) {
    const { events, result } = run(body, size);
    assert.deepEqual(result, {
      text: "Héllo",
      reasoning: "hmm",
      toolCalls: null,
      usage: { prompt_tokens: 3 },
      finishReason: "stop",
      error: null,
      skipped: 0,
    });
    assert.deepEqual(events, [
      { type: "reasoning", delta: "hm" },
      { type: "reasoning", delta: "m" },
      { type: "text", delta: "Hé" },
      { type: "text", delta: "llo" },
    ]);
  }
});

test("a last line without newline is kept, and end() is idempotent", () => {
  const parser = createStreamParser();
  parser.push(`data:${JSON.stringify(delta({ content: "a" }))}\n`);
  parser.push(`data:${JSON.stringify(delta({ content: "b" }))}`);
  assert.deepEqual(parser.end(), [{ type: "text", delta: "b" }]);
  assert.deepEqual(parser.end(), []);
  assert.equal(parser.result.text, "ab");
});

test("events arrive as soon as their line is complete", () => {
  const parser = createStreamParser();
  const line = `data: ${JSON.stringify(delta({ content: "a" }))}\n`;
  assert.deepEqual(parser.push(line), [{ type: "text", delta: "a" }]);
});

test("one event over several data lines", () => {
  const pretty = JSON.stringify(delta({ content: "x", extra: {} }), null, 1);
  const body = pretty
    .split("\n")
    .map((l) => `data: ${l}\n`)
    .join("");
  const { result } = run(`event: message\n${body}\n`);
  assert.equal(result.text, "x");
  assert.equal(result.skipped, 0);
});

test("bad JSON is skipped and counted, neighbours survive", () => {
  const good = (c) => `data: ${JSON.stringify(delta({ content: c }))}\n`;
  const { result } = run(
    `${good("a")}data: {"choices": oops\n${good("b")}\ndata: {bad\n\n${good("c")}data: null\n\ndata: {"cut":`,
  );
  assert.equal(result.text, "abc");
  assert.equal(result.skipped, 3);
});

test("only choice 0 counts; a full message works like a delta", () => {
  const { result } = run(
    sse({
      choices: [
        { index: 1, delta: { content: "no" } },
        { index: 0, message: { content: "yes" } },
      ],
    }),
  );
  assert.equal(result.text, "yes");
});

test("a final full message does not repeat streamed deltas", () => {
  const call = { index: 0, id: "a", function: { name: "f", arguments: "{}" } };
  const { result } = run(
    sse(delta({ content: "Hel" }), delta({ tool_calls: [call] }), {
      choices: [{ message: { content: "Hello", tool_calls: [call] } }],
    }),
  );
  assert.equal(result.text, "Hello");
  assert.equal(result.toolCalls[0].function.arguments, "{}");
});

test("tool calls accumulate by index and keep the first id", () => {
  const part = (index, id, name, args) =>
    delta({ tool_calls: [{ index, id, function: { name, arguments: args } }] });
  const { events, result } = run(
    sse(
      part(0, "x", "read", '{"p"'),
      part(1, undefined, "list", ""),
      part(0, "later", undefined, ":1}"),
      part(1, undefined, undefined, "{}"),
    ),
  );
  assert.deepEqual(result.toolCalls, [
    {
      id: "x",
      type: "function",
      function: { name: "read", arguments: '{"p":1}' },
    },
    {
      id: "call_2",
      type: "function",
      function: { name: "list", arguments: "{}" },
    },
  ]);
  assert.equal(events.filter((e) => e.type === "tool").length, 4);
});

test("tool calls without index match by id, else a name starts one", () => {
  const part = (id, name, args) =>
    delta({ tool_calls: [{ id, function: { name, arguments: args } }] });
  const { result } = run(
    sse(
      part("a", "one", "1"),
      part("b", "two", "2"),
      part("a", undefined, "1"),
      part(undefined, "three", "3"),
      part(undefined, undefined, "3"),
    ),
  );
  assert.deepEqual(
    result.toolCalls.map((c) => [c.function.name, c.function.arguments]),
    [
      ["one", "11"],
      ["two", "2"],
      ["three", "33"],
    ],
  );
  assert.equal(new Set(result.toolCalls.map((c) => c.id)).size, 3);
});

test("a made-up id never collides with a given one", () => {
  const { result } = run(
    sse(
      delta({
        tool_calls: [
          { index: 0, function: { name: "a" } },
          { index: 1, id: "call_1", function: { name: "b" } },
        ],
      }),
    ),
  );
  assert.equal(new Set(result.toolCalls.map((c) => c.id)).size, 2);
});

test("an error in the middle of a stream", () => {
  const { result } = run(
    sse(delta({ content: "a" }), {
      error: { message: "Upstream died", code: 502 },
    }),
  );
  assert.equal(result.error, "Upstream died");
  assert.equal(result.text, "a");
  assert.equal(run(`{"error":"no memory"}\n`).result.error, "no memory");
  assert.equal(run(sse({ error: { code: 502 } })).result.error, "Error 502");
});

test("Ollama's native lines", () => {
  const { result } = run(
    [
      { message: { content: "a" }, done: false },
      { message: { content: "a", thinking: "t" }, done: false },
      {
        message: {
          content: "",
          tool_calls: [{ function: { name: "f", arguments: { p: 1 } } }],
        },
        done: false,
      },
      {
        message: { content: "" },
        done: true,
        done_reason: "stop",
        prompt_eval_count: 5,
        eval_count: 2,
      },
    ]
      .map((o) => JSON.stringify(o))
      .join("\n"),
    7,
  );
  assert.equal(result.text, "aa");
  assert.equal(result.reasoning, "t");
  assert.equal(result.toolCalls[0].function.arguments, '{"p":1}');
  assert.equal(result.finishReason, "stop");
  assert.equal(result.usage.prompt_tokens, 5);
  assert.equal(result.usage.completion_tokens, 2);
});

test("odd shapes never throw", () => {
  const { result } = run(
    sse(
      { choices: null },
      { choices: [null] },
      delta(null),
      delta({ content: 5, tool_calls: "x" }),
      delta({ tool_calls: [null, {}, { index: 0, function: null }] }),
      [],
    ),
  );
  assert.equal(result.text, "");
});

test("parseCompletion has the same shape", () => {
  const r = parseCompletion({
    choices: [
      {
        message: {
          content: "hi",
          tool_calls: [{ id: "a", function: { name: "f", arguments: "{}" } }],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { total_tokens: 1 },
  });
  assert.equal(r.text, "hi");
  assert.equal(r.toolCalls[0].id, "a");
  assert.equal(r.finishReason, "tool_calls");
  assert.deepEqual(r.usage, { total_tokens: 1 });
  assert.equal(r.error, null);
  assert.equal(parseCompletion({ error: { message: "x" } }).error, "x");
  assert.ok(parseCompletion(null).error);
});

test("describeHttpError says what to do", () => {
  const d = describeHttpError;
  assert.match(d(401, "", "openrouter"), /key/i);
  assert.match(d(403, "", "openrouter"), /key/i);
  assert.match(d(402, "", "openrouter"), /credit/i);
  assert.match(d(404, "", "openrouter"), /model/i);
  assert.match(d(404, "", "ollama"), /ollama pull <model>/);
  assert.match(
    d(404, '{"error":{"message":"model \\"qwen3:8b\\" not found"}}', "ollama"),
    /`ollama pull qwen3:8b`/,
  );
  assert.match(d(408, "", "openrouter"), /again/i);
  assert.match(d(429, "", "openrouter"), /again/i);
  assert.match(d(503, "", "openrouter"), /again/i);
  assert.match(d(418, "teapot", "openrouter"), /418.*teapot/);
});

test("describeHttpError trims and hides keys", () => {
  const message = `Bad sk-or-v1-abc***.def and Bearer abc.def-1 ${"x ".repeat(300)}`;
  const text = describeHttpError(
    401,
    JSON.stringify({ error: { message } }),
    "openrouter",
  );
  assert.ok(text.includes("Bad [hidden] and [hidden] x"));
  assert.ok(!/abc|def/.test(text));
  assert.ok(text.length < 400);
  // A key that straddles the cut must not leak its first half.
  const edge = describeHttpError(
    400,
    "y".repeat(10) + " ".repeat(1) + "z ".repeat(90) + "sk-secretsecret",
    "openrouter",
  );
  assert.ok(!edge.includes("sk-s"));
  assert.ok(!describeHttpError(502, "<html>Bad</html>", "x").includes("<"));
  assert.match(describeHttpError(400, "a disk-full error", "x"), /disk-full/);
});

test("isRetryable", () => {
  for (const s of [408, 429, 500, 502, 503, 504, 529])
    assert.equal(isRetryable(s), true, String(s));
  for (const s of [200, 400, 401, 402, 403, 404, 422, undefined])
    assert.equal(isRetryable(s), false, String(s));
});

test("retryDelay grows, jitters, caps, honours Retry-After", () => {
  const max = [0, 1, 2, 10, 5000].map((n) => retryDelay(n, null, () => 1));
  assert.deepEqual(max, [1000, 2000, 4000, 20000, 20000]);
  assert.ok(retryDelay(3, null, () => 0) < retryDelay(3, null, () => 1));
  assert.ok(retryDelay(0, null, () => 0) > 0);
  assert.equal(retryDelay(0, "7"), 7000);
  assert.equal(retryDelay(0, "3600"), 20000);
  const soon = new Date(Date.now() + 10000).toUTCString();
  const wait = retryDelay(0, soon);
  assert.ok(wait > 7000 && wait <= 10000, String(wait));
  assert.equal(retryDelay(0, "Wed, 21 Oct 2015 07:28:00 GMT"), 0);
  assert.equal(
    retryDelay(0, "-5", () => 1),
    1000,
  );
  assert.equal(
    retryDelay(0, "soon", () => 1),
    1000,
  );
});
