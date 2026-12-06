import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "../src/ledger.ts";

test("session costs add only recorded costs for the same session", () => {
  const summary = summarize([
    { at: "2026-11-30T01:00:00.000Z", model: "relay/demo", route: "chat-translate", status: 200, ms: 1, sessionId: "10", costUsd: 0.2, inputTokens: 100, cachedTokens: 40 },
    { at: "2026-11-30T01:01:00.000Z", model: "relay/demo", route: "chat-translate", status: 200, ms: 1, sessionId: "10", costUsd: 0.3, inputTokens: 50, cachedTokens: 10 },
    { at: "2026-11-30T01:02:00.000Z", model: "relay/demo", route: "chat-translate", status: 200, ms: 1, sessionId: "11", costUsd: 1 },
  ], "all", new Date("2026-11-30T12:00:00.000Z"));
  assert.equal(summary.sessionCosts["10"], 0.5);
  assert.equal(summary.sessionCosts["11"], 1);
  const row = summary.sessionModels["10"]?.[0];
  assert.equal(row?.calls, 2);
  assert.equal(row?.costUsd, 0.5);
});
