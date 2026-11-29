import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "../src/ledger.ts";

test("usage summary groups recorded calls by day, source, and model", () => {
  const summary = summarize([
    { at: "2026-11-30T01:00:00.000Z", model: "relay/demo", providerId: "relay", route: "chat-translate", status: 200, ms: 1, inputTokens: 4, outputTokens: 2 },
    { at: "2026-11-30T02:00:00.000Z", model: "relay/demo", providerId: "relay", route: "chat-translate", status: 200, ms: 1, inputTokens: 3, outputTokens: 1 },
  ], "all", new Date("2026-11-30T12:00:00.000Z"));
  assert.equal(summary.modelDays.filter((row: { calls: number }) => row.calls).length, 1);
  assert.equal(summary.modelDays.find((row: { calls: number }) => row.calls)?.model, "demo");
  assert.equal(summary.modelDays.find((row: { calls: number }) => row.calls)?.calls, 2);
});
