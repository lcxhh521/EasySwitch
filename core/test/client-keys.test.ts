import assert from "node:assert/strict";
import test from "node:test";
import { clientDecision, clientHash, clientWindows, startOfWeek } from "../src/client-keys.ts";
import type { GatewayLogEntry } from "../src/types.ts";

test("a client budget counts today's usage and hides the token", () => {
  const now = new Date(2026, 11, 9, 8);
  const stamp = (date: Date) => {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:00:00`;
  };
  const entry = (client: string, at: string, tokens: number): GatewayLogEntry => ({ at, model: "relay/coder", route: "chat-translate", status: 200, ms: 1, client, inputTokens: tokens, outputTokens: 0 });
  const weekStart = startOfWeek(now);
  const usage = clientWindows([
    entry("phone", stamp(new Date(2026, 11, 9, 1)), 5),
    entry("phone", stamp(new Date(weekStart.getTime() + 60 * 60 * 1000)), 7),
    entry("phone", stamp(new Date(weekStart.getTime() - 60 * 60 * 1000)), 100),
    entry("other", stamp(new Date(2026, 11, 9, 2)), 9),
  ], "phone", now);
  assert.equal(usage.day.tokens, 5);
  assert.equal(usage.week.tokens, 12);
  assert.equal(usage.month.tokens, 112);
  assert.deepEqual(clientDecision({ id: "c1", name: "phone", tokenHash: clientHash("secret-token"), createdAt: now.toISOString(), dailyTokens: 5 }, usage), { ok: false, error: "这个客户端今天的 token 额度已经用完" });
  assert.equal(clientDecision({ id: "c1", name: "phone", tokenHash: "hash", createdAt: now.toISOString(), weeklyTokens: usage.week.tokens }, usage).ok, false);
  assert.equal(clientDecision({ id: "c1", name: "phone", tokenHash: "hash", createdAt: now.toISOString(), monthlyTokens: usage.month.tokens + 1 }, usage).ok, true);
  assert.equal(JSON.stringify(usage).includes("secret-token"), false);
});
