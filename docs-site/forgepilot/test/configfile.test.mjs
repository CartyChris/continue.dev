import test from "node:test";
import assert from "node:assert/strict";
import { exportConfig, importConfig } from "../src/core/configfile.mjs";
import { parseYaml, toYaml } from "../src/core/yaml.mjs";

const state = {
  provider: "ollama",
  selectedModel: "openrouter/auto",
  autocompleteModel: "local/qwen:7b",
  models: [
    { id: "other/one", name: "Other", context_length: 1000 },
    {
      id: "openrouter/auto",
      name: "Auto",
      context_length: 200000,
      apiKey: "sk-SECRET",
    },
    { id: "local/qwen:7b", name: "Ollama · qwen:7b" },
    { id: "cloud/fake", name: "Local · fake" },
    { id: "local/ollama", name: "Local model (Ollama)" },
  ],
  rules: ["Be brief", 7],
  docs: [
    { url: "https://x.dev/docs", content: "long", when: "now" },
    { url: "https://y.dev/", title: "Y docs", content: "", when: "" },
  ],
  prompts: [{ name: "fix", description: "Fix it", prompt: "Fix:\nthis" }],
  settings: { temperature: 0.4, topP: 0.9, topK: 40, maxTokens: 2048 },
  apiKey: "sk-SECRET",
};

test("exports a Continue config without any key", () => {
  const cfg = exportConfig(state);
  assert.deepEqual(Object.keys(cfg), [
    "name",
    "version",
    "schema",
    "models",
    "rules",
    "docs",
    "prompts",
  ]);
  assert.equal(cfg.schema, "v1");
  assert.deepEqual(cfg.models[0], {
    name: "Auto",
    provider: "openrouter",
    model: "openrouter/auto",
    roles: ["chat", "edit", "apply"],
    defaultCompletionOptions: {
      contextLength: 200000,
      maxTokens: 2048,
      temperature: 0.4,
      topP: 0.9,
      topK: 40,
    },
  });
  const by = Object.fromEntries(cfg.models.map((m) => [m.name, m]));
  assert.equal(by["Ollama · qwen:7b"].provider, "ollama");
  assert.equal(by["Ollama · qwen:7b"].model, "qwen:7b");
  assert.deepEqual(by["Ollama · qwen:7b"].roles, ["autocomplete"]);
  assert.equal(by["Local · fake"].provider, "openrouter");
  assert.equal(by["Local model (Ollama)"].provider, "ollama");
  assert.equal(by["Local model (Ollama)"].model, "AUTODETECT");
  assert.deepEqual(cfg.rules, ["Be brief"]);
  assert.deepEqual(cfg.docs, [
    { name: "x.dev", startUrl: "https://x.dev/docs" },
    { name: "Y docs", startUrl: "https://y.dev/" },
  ]);
  assert.deepEqual(cfg.prompts, state.prompts);
  assert.doesNotMatch(toYaml(cfg), /SECRET|apiKey/);
  assert.deepEqual(parseYaml(toYaml(cfg)), cfg);
});

test("the chosen model survives a catalog of hundreds", () => {
  const models = Array.from({ length: 300 }, (_, i) => ({ id: `a/${i}` }));
  const cfg = exportConfig({ models, selectedModel: "a/299" });
  assert.equal(cfg.models[0].model, "a/299");
  assert.equal(cfg.models.length, 50);
});

test("an export imports back", () => {
  const cfg = exportConfig(state);
  const back = importConfig(toYaml(cfg));
  assert.deepEqual(back, {
    models: cfg.models,
    rules: cfg.rules,
    docs: cfg.docs,
    prompts: cfg.prompts,
    agents: [],
    warnings: [],
  });
  assert.deepEqual(importConfig(JSON.stringify(cfg)), back);
  assert.doesNotThrow(() => importConfig(toYaml(exportConfig({}))));
});

test("keys are dropped with a warning that never shows the value", () => {
  const out = importConfig(`
name: x
version: 1.0.0
models:
  - {name: Claude, provider: anthropic, model: claude, apiKey: sk-SECRET}
  - {name: Free, provider: ollama, model: llama}
`);
  assert.equal(out.models.length, 2);
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0], /Claude/);
  assert.doesNotMatch(JSON.stringify(out), /SECRET|apiKey"/);
  for (const broken of [
    '{"models":[{"apiKey":"sk-SECRET" oops',
    "apiKey: sk-SECRET: x",
    'apiKey: "sk-SECRET',
    "apiKey: 'a' sk-SECRET",
    "apiKey: @sk-SECRET",
    "sk-SECRET",
  ])
    assert.throws(
      () => importConfig(broken),
      (e) => !/SECRET/.test(e.message) && e.message.length > 10,
      broken,
    );
});

test("reads the older config.json", () => {
  const out = importConfig(
    JSON.stringify({
      models: [
        {
          title: "GPT",
          provider: "openai",
          model: "gpt-4o",
          apiKey: "sk-SECRET",
          contextLength: 8000,
          completionOptions: { temperature: 0.2, junk: 1, topP: "x" },
        },
      ],
      tabAutocompleteModel: { title: "Tab", provider: "ollama", model: "sc" },
      systemMessage: "Be kind",
      customCommands: [
        { name: "test", description: "d", prompt: "Write tests" },
      ],
      docs: [
        { title: "Site", startUrl: "https://a.dev" },
        { title: "Bad", startUrl: "javascript:alert(1)" },
      ],
      agents: [{ name: "Mentor", prompt: "Teach", model: "m" }],
    }),
  );
  assert.deepEqual(out.models, [
    {
      name: "GPT",
      provider: "openai",
      model: "gpt-4o",
      roles: ["chat"],
      defaultCompletionOptions: { contextLength: 8000, temperature: 0.2 },
    },
    {
      name: "Tab",
      provider: "ollama",
      model: "sc",
      roles: ["autocomplete"],
      defaultCompletionOptions: {},
    },
  ]);
  assert.deepEqual(out.rules, ["Be kind"]);
  assert.deepEqual(out.docs, [{ name: "Site", startUrl: "https://a.dev" }]);
  assert.deepEqual(out.prompts, [
    { name: "test", description: "d", prompt: "Write tests" },
  ]);
  assert.deepEqual(out.agents, [
    { name: "Mentor", prompt: "Teach", model: "m" },
  ]);
  assert.equal(out.warnings.length, 2);
  assert.doesNotMatch(JSON.stringify(out), /SECRET/);
});

test("wrong types and sizes are dropped, not trusted", () => {
  const out = importConfig(
    JSON.stringify({
      models: [
        5,
        null,
        [],
        { uses: "anthropic/claude" },
        { name: "no model", provider: "x" },
        { model: "m", provider: "p", name: {}, roles: ["chat", "root", 4] },
      ],
      rules: ["ok", {}, 4, { name: "n", rule: "obj" }, "x".repeat(50000)],
      docs: "https://a.dev",
      prompts: [{ name: "a" }, { name: "b", prompt: "p" }],
      agents: { a: 1 },
    }),
  );
  assert.deepEqual(out.models, [
    {
      name: "m",
      provider: "p",
      model: "m",
      roles: ["chat"],
      defaultCompletionOptions: {},
    },
  ]);
  assert.deepEqual(out.rules.slice(0, 2), ["ok", "obj"]);
  assert.equal(out.rules.length, 3);
  assert.equal(out.rules[2].length, 20000);
  assert.deepEqual(out.docs, []);
  assert.deepEqual(out.prompts, [{ name: "b", description: "", prompt: "p" }]);
  assert.deepEqual(out.agents, []);
  assert.ok(out.warnings.length >= 5);
  const many = importConfig(
    JSON.stringify({ rules: Array.from({ length: 5000 }, () => "r") }),
  );
  assert.equal(many.rules.length, 100);
  assert.equal(many.warnings.length, 1);
  for (const bad of ["", "[]", "text", "4", null, "a: ".padEnd(2e6, "x")])
    assert.throws(() => importConfig(bad), Error);
});
