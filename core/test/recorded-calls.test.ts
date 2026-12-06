import assert from "node:assert/strict";
import test from "node:test";
import { recordedCalls } from "../src/ledger.ts";
import { recentCalls } from "../src/ledger.ts";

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
      poolReason: "按权重，数字更大的先试",
    },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.route, "translate");
  assert.equal(calls[0]?.pricing, "estimated");
  assert.equal(calls[0]?.dropped, 1);
  assert.equal(calls[0]?.inputTokens, 100);
  const encoded = JSON.stringify(calls);
  assert.doesNotMatch(encoded, /prompt|secret|web_search|k-secret|note|keyId|按权重/i);
});

test("recent calls are the newest safe rows and nothing else", () => {
  const base = {
    model: "relay/demo",
    providerId: "relay",
    route: "chat-translate" as const,
    harness: "codex",
    status: 200,
    ms: 10,
    keyId: "k-secret",
    note: "prompt secret",
    keyNote: "kept out",
    dropped: ["tool:web_search"],
  };
  const calls = recentCalls([
    { ...base, at: "2026-11-30T01:00:00.000Z", inputTokens: 1 },
    { ...base, at: "2026-11-30T03:00:00.000Z", inputTokens: 3 },
    { ...base, at: "2026-11-30T02:00:00.000Z", inputTokens: 2 },
  ], 2);
  assert.deepEqual(calls.map(call => call.at), ["2026-11-30T03:00:00.000Z", "2026-11-30T02:00:00.000Z"]);
  assert.equal(calls[0] && calls[0].inputTokens, 3);
  assert.doesNotMatch(JSON.stringify(calls), /prompt|secret|web_search|k-secret|note|keyId/i);
});
