import { createHash, randomBytes } from "node:crypto";
import type { ClientAccess, GatewayLogEntry } from "./types.ts";

export function clientToken(): string {
  return `es-client-${randomBytes(18).toString("base64url")}`;
}

export function clientId(): string {
  return `c${randomBytes(4).toString("hex")}`;
}

export function clientHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function startOfDay(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

export function clientUsage(entries: readonly GatewayLogEntry[], name: string, now = new Date()): { tokens: number; usd: number } {
  const start = startOfDay(now).getTime();
  let tokens = 0;
  let usd = 0;
  for (const entry of entries) {
    if (entry.client !== name || Date.parse(entry.at) < start) continue;
    tokens += (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0);
    usd += entry.costUsd ?? 0;
  }
  return { tokens, usd };
}

export function clientDecision(client: ClientAccess, usage: { tokens: number; usd: number }): { ok: true } | { ok: false; error: string } {
  if (client.dailyTokens !== undefined && usage.tokens >= client.dailyTokens) return { ok: false, error: "这个客户端今天的 token 额度已经用完" };
  if (client.dailyUsd !== undefined && usage.usd >= client.dailyUsd) return { ok: false, error: "这个客户端今天的花费额度已经用完" };
  return { ok: true };
}
