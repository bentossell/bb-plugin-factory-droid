import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createFactoryDroidDialect, factoryModelSupport } from "../lib/reasoning.ts";

// session/new's `models` block from droid 1.28.0 (`droid exec --output-format acp`).
const recorded: unknown = JSON.parse(
  readFileSync(new URL("./fixtures/droid-1.28.0-session-models.json", import.meta.url), "utf8"),
);

function levels(support: ReturnType<typeof factoryModelSupport>, modelId: string): string[] | undefined {
  return support.get(modelId)?.supportedReasoningEfforts.map((effort) => effort.reasoningEffort);
}

test("reads every recorded Droid model's own levels and default", () => {
  const support = factoryModelSupport(recorded);
  assert.equal(support.size, 81);
  assert.deepEqual(levels(support, "claude-opus-5-5"), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(support.get("claude-opus-5-5")?.defaultReasoningEffort, "medium");
  assert.deepEqual(levels(support, "gemini-3.8-flash"), ["low", "medium", "high"]);
  assert.deepEqual(levels(support, "gemini-4-neon"), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(levels(support, "glm-5.3"), ["low", "high", "max"]);
  assert.equal(support.get("glm-5.3")?.defaultReasoningEffort, "max");
  assert.deepEqual(levels(support, "inkling"), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(levels(support, "gpt-6.1-terra"), ["none", "low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(levels(support, "auto"), ["none"]);
  // The fault this fixes: 0.2.1 gave all 81 models one identical ladder.
  const distinct = new Set([...support.values()].map((model) => JSON.stringify(model.supportedReasoningEfforts)));
  assert.ok(distinct.size > 10, `expected many distinct ladders, got ${distinct.size}`);
});

test("keeps Droid's own level ids, with labels for the ones bb has no name for", () => {
  const inkling = factoryModelSupport(recorded).get("inkling");
  assert.deepEqual(inkling?.supportedReasoningEfforts.slice(0, 3), [
    { reasoningEffort: "off", label: "Off", description: "No extended thinking" },
    { reasoningEffort: "minimal", label: "Minimal", description: "Minimal reasoning effort" },
    { reasoningEffort: "low", description: "Low reasoning effort" },
  ]);
  assert.deepEqual(inkling?.supportedServiceTiers, []);
  assert.equal(inkling?.reasoningDiscovery, "known");
});

test("falls back to a listed level when Droid's default is missing or unlisted", () => {
  const support = factoryModelSupport({
    availableModels: [
      { modelId: "a", _meta: { factory: { supportedReasoningEfforts: ["low", "high", "max"] } } },
      { modelId: "b", _meta: { factory: { supportedReasoningEfforts: ["low", "medium"], defaultReasoningEffort: "max" } } },
    ],
  });
  assert.equal(support.get("a")?.defaultReasoningEffort, "low");
  assert.equal(support.get("b")?.defaultReasoningEffort, "medium");
});

test("skips models it cannot read and never throws on a malformed block", () => {
  assert.equal(factoryModelSupport(undefined).size, 0);
  assert.equal(factoryModelSupport({ availableModels: "nope" }).size, 0);
  const support = factoryModelSupport({
    availableModels: [
      { modelId: "no-meta" },
      { modelId: "bad-levels", _meta: { factory: { supportedReasoningEfforts: [1, "high"] } } },
      { modelId: "", _meta: { factory: { supportedReasoningEfforts: ["high"] } } },
      { modelId: "ok", _meta: { factory: { supportedReasoningEfforts: ["high", "high"], defaultReasoningEffort: "high" } } },
    ],
  });
  assert.deepEqual([...support.keys()], ["ok"]);
  assert.deepEqual(levels(support, "ok"), ["high"]);
});

test("dialect puts Droid's levels back on the current model after bb's live probe", () => {
  const dialect = createFactoryDroidDialect("factory-droid");
  assert.equal(dialect.id, "factory-droid");
  dialect.modelSupportFromSessionModels(recorded);
  // bb's live probe of the current model reports Droid's saved level ("max")
  // as the default; the dialect restores the model's own default.
  const probed = {
    id: "gpt-6-luna",
    model: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    reasoningDiscovery: "known",
    supportedReasoningEfforts: [{ reasoningEffort: "max", label: "Max", description: "Max" }],
    defaultReasoningEffort: "max",
    isDefault: true,
  };
  const presented = dialect.presentModel(probed);
  assert.equal(presented.defaultReasoningEffort, "medium");
  assert.equal(presented.isDefault, true);
  assert.equal(presented.displayName, "GPT-6 Luna");
  assert.deepEqual(
    (presented.supportedReasoningEfforts as { reasoningEffort: string }[]).map((effort) => effort.reasoningEffort),
    ["none", "low", "medium", "high", "xhigh", "max"],
  );
  const unknown = { id: "not-from-droid", defaultReasoningEffort: "high" };
  assert.equal(dialect.presentModel(unknown), unknown);
});

test("dialect keeps the last good catalog when a later session/new has no metadata", () => {
  const dialect = createFactoryDroidDialect("factory-droid");
  dialect.modelSupportFromSessionModels(recorded);
  assert.equal(dialect.modelSupportFromSessionModels({ availableModels: [{ modelId: "x" }] }).size, 0);
  assert.equal(dialect.presentModel({ id: "glm-5.3", defaultReasoningEffort: "high" }).defaultReasoningEffort, "max");
});
