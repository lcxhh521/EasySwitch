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

/** Monday at local midnight. */
export function startOfWeek(now = new Date()): Date {
  const day = startOfDay(now);
  const weekday = day.getDay();
  day.setDate(day.getDate() - (weekday === 0 ? 6 : weekday - 1));
  return day;
}

export function startOfMonth(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

export function clientUsage(entries: readonly GatewayLogEntry[], name: string, since: Date): { tokens: number; usd: number } {
  const start = since.getTime();
  let tokens = 0;
  let usd = 0;
  for (const entry of entries) {
    if (entry.client !== name || Date.parse(entry.at) < start) continue;
    tokens += (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0);
    usd += entry.costUsd ?? 0;
  }
  return { tokens, usd };
}

export function clientWindows(entries: readonly GatewayLogEntry[], name: string, now = new Date()) {
  return {
    day: clientUsage(entries, name, startOfDay(now)),
    week: clientUsage(entries, name, startOfWeek(now)),
    month: clientUsage(entries, name, startOfMonth(now)),
  };
}

export function clientDecision(client: ClientAccess, usage: { day: { tokens: number; usd: number }; week: { tokens: number; usd: number }; month: { tokens: number; usd: number } }): { ok: true } | { ok: false; error: string } {
  if (client.dailyTokens !== undefined && usage.day.tokens >= client.dailyTokens) return { ok: false, error: "这个客户端今天的 token 额度已经用完" };
  if (client.dailyUsd !== undefined && usage.day.usd >= client.dailyUsd) return { ok: false, error: "这个客户端今天的花费额度已经用完" };
  if (client.weeklyTokens !== undefined && usage.week.tokens >= client.weeklyTokens) return { ok: false, error: "这个客户端本周的 token 额度已经用完" };
  if (client.weeklyUsd !== undefined && usage.week.usd >= client.weeklyUsd) return { ok: false, error: "这个客户端本周的花费额度已经用完" };
  if (client.monthlyTokens !== undefined && usage.month.tokens >= client.monthlyTokens) return { ok: false, error: "这个客户端本月的 token 额度已经用完" };
  if (client.monthlyUsd !== undefined && usage.month.usd >= client.monthlyUsd) return { ok: false, error: "这个客户端本月的花费额度已经用完" };
  return { ok: true };
}
