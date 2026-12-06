import assert from "node:assert/strict";
import test from "node:test";
import { mappedModel, restoreModel, restoreSseData } from "../src/model-map.ts";

test("a model alias maps once and the reply keeps the asked name", () => {
  const maps = [{ from: "fast", to: "relay/coder" }, { from: "relay/coder", to: "relay/other" }];
  assert.equal(mappedModel(maps, "fast"), "relay/coder");
  assert.equal(mappedModel(maps, "relay/coder"), "relay/other");
  assert.equal(mappedModel(maps, "plain"), "plain");
  const json = { model: "coder", choices: [] };
  restoreModel(json, "fast");
  assert.equal(json.model, "fast");
  assert.equal(restoreSseData(JSON.stringify({ model: "coder", choices: [{ delta: { content: "coder" } }] }), "fast"), JSON.stringify({ model: "fast", choices: [{ delta: { content: "coder" } }] }));
  assert.equal(restoreSseData("[DONE]", "fast"), "[DONE]");
});
