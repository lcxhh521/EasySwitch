import assert from "node:assert/strict";
import test from "node:test";
import { recordedCalls } from "../src/ledger.ts";

test("recorded calls keep usage numbers and drop notes, key ids, and tool names", () => {
  const calls = recordedCalls([
    {
      at: "2026-11-30T01:02:00.000Z",
      model: "relay/demo",
      providerId: "relay",
      route: "chat-translate",
      harness: "codex",
      sessionId: "10",
      status: 200,
      ms: 150,
      attempt: 2,
      attempts: 3,
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 25,
      costUsd: 0.5,
      dropped: ["tool:web_search"],
      keyId: "k-secret",
      note: "prompt secret",
      keyNote: "上一把 Key 被限流，已经换下一把",
    },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.route, "translate");
  assert.equal(calls[0]?.pricing, "estimated");
  assert.equal(calls[0]?.dropped, 1);
  assert.equal(calls[0]?.inputTokens, 100);
  const encoded = JSON.stringify(calls);
  assert.doesNotMatch(encoded, /prompt|secret|web_search|k-secret|note|keyId/i);
});
