import assert from "node:assert/strict";
import test from "node:test";
import { contextFill, normalizeContextWindows } from "../src/context-window.ts";

test("context fill is the share of a saved window", () => {
  assert.deepEqual(contextFill(250, 1000), { contextWindow: 1000, contextPercent: 25 });
  assert.deepEqual(contextFill(1500, 1000), { contextWindow: 1000, contextPercent: 150 });
  assert.equal(contextFill(undefined, 1000), undefined);
  assert.equal(contextFill(10, undefined), undefined);
  const saved = normalizeContextWindows({ "relay/coder": 1000 });
  assert.equal("windows" in saved && saved.windows["relay/coder"], 1000);
  assert.equal("error" in normalizeContextWindows({ "not a model": 10 }), true);
  assert.equal(JSON.stringify(saved).includes("secret"), false);
});
