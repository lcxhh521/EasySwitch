import assert from "node:assert/strict";
import test from "node:test";
import { clientDecision, clientHash, clientUsage } from "../src/client-keys.ts";
import type { GatewayLogEntry } from "../src/types.ts";

test("a client budget counts today's usage and hides the token", () => {
  const now = new Date("2026-12-07T08:00:00");
  const entry = (client: string, at: string, tokens: number): GatewayLogEntry => ({ at, model: "relay/coder", route: "chat-translate", status: 200, ms: 1, client, inputTokens: tokens, outputTokens: 0 });
  const usage = clientUsage([entry("phone", "2026-12-07T01:00:00", 5), entry("phone", "2026-12-06T23:00:00", 100), entry("other", "2026-12-07T02:00:00", 9)], "phone", now);
  assert.equal(usage.tokens, 5);
  assert.deepEqual(clientDecision({ id: "c1", name: "phone", tokenHash: clientHash("secret-token"), createdAt: now.toISOString(), dailyTokens: 5 }, usage), { ok: false, error: "这个客户端今天的 token 额度已经用完" });
  assert.equal(clientDecision({ id: "c1", name: "phone", tokenHash: "hash", createdAt: now.toISOString(), dailyTokens: 6 }, usage).ok, true);
  assert.equal(JSON.stringify(usage).includes("secret-token"), false);
});
