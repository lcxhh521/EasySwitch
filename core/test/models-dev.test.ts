import assert from "node:assert/strict";
import test from "node:test";
import { modelsDevSupplements } from "../src/models-dev.ts";

const catalog = {
  openai: { models: { "gpt-test": { limit: { context: 1000 }, cost: { input: 2, output: 8, cache_read: 0.5 } } } },
};

test("models.dev fills missing prices and windows without replacing what the user set", () => {
  const filled = modelsDevSupplements(catalog, "openai", "relay", ["gpt-test", "missing"], {}, {});
  assert.equal("error" in filled, false);
  if ("error" in filled) return;
  assert.deepEqual(filled.filled, ["gpt-test"]);
  assert.equal(filled.windows["relay/gpt-test"], 1000);
  assert.equal(filled.prices["gpt-test"]?.input, 2);
  assert.equal(filled.prices["gpt-test"]?.cacheRead, 0.5);
  const kept = modelsDevSupplements(catalog, "openai", "relay", ["gpt-test"], { "gpt-test": { input: 9, output: 9, cacheRead: 0, cacheWrite: 0 } }, { "relay/gpt-test": 5 });
  if ("error" in kept) return;
  assert.deepEqual(kept.filled, []);
  assert.equal(JSON.stringify(filled).includes("secret"), false);
});
