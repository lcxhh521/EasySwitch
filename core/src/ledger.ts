import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";
import type { GatewayLogEntry } from "./types.ts";
import { resumeCommand } from "./resume-command.ts";

/**
 * Usage ledger: one JSON line per gateway request, numbers only — never
 * prompt or answer content. Kept beside state.json so the console can show
 * usage over days without a database.
 */
export class Ledger {
  private readonly file: string;

  constructor(dir: string = dataDir()) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "usage.jsonl");
  }

  append(entry: GatewayLogEntry): void {
    try {
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      // Usage accounting must never break a request.
    }
  }

  /** Entries at or after `since`, newest last. Reads at most the last 50k lines. */
  read(since?: Date): GatewayLogEntry[] {
    if (!existsSync(this.file)) return [];
    const lines = readFileSync(this.file, "utf8").split("\n").filter(Boolean).slice(-50_000);
    const out: GatewayLogEntry[] = [];
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as GatewayLogEntry;
        if (!since || new Date(entry.at) >= since) out.push(entry);
      } catch {
        // A torn last line from a crash: skip it.
      }
    }
    return out;
  }
}

export type UsageRange = "today" | "7d" | "30d" | "all";

interface Totals {
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** Calls whose upstream reported no usage (passthrough routes). */
  unmetered: number;
  /** Estimated USD at pay-as-you-go prices, over the calls that could be priced. */
  costUsd: number;
  /** Calls with usage but no known price; their cost is missing, not zero. */
  unpriced: number;
  /** Calls on a flat subscription: tokens count, per-call cost does not. */
  subscription: number;
  /** Sum of recorded request durations. */
  durationMs: number;
  /** Calls translated into another protocol. */
  translated: number;
  /** Calls forwarded in the inbound protocol. */
  passthrough: number;
  /** Calls that were not the first attempt. */
  retries: number;
  /** Calls that dropped at least one tool. */
  dropped: number;
}

function emptyTotals(): Totals {
  return { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, unmetered: 0, costUsd: 0, unpriced: 0, subscription: 0, durationMs: 0, translated: 0, passthrough: 0, retries: 0, dropped: 0 };
}

function add(t: Totals, e: GatewayLogEntry): void {
  t.calls += 1;
  if (e.status >= 400) t.errors += 1;
  if (e.inputTokens === undefined && e.outputTokens === undefined) t.unmetered += 1;
  t.inputTokens += e.inputTokens ?? 0;
  t.outputTokens += e.outputTokens ?? 0;
  t.cachedTokens += e.cachedTokens ?? 0;
  t.costUsd += e.costUsd ?? 0;
  if (e.costNote === "unpriced") t.unpriced += 1;
  if (e.costNote === "subscription") t.subscription += 1;
  if (Number.isFinite(e.ms) && e.ms > 0) t.durationMs += e.ms;
  if (e.route === "chat-translate") t.translated += 1;
  else t.passthrough += 1;
  if ((e.attempt ?? 1) > 1) t.retries += 1;
  if (e.dropped?.length) t.dropped += 1;
}

function dayKey(at: string): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function rangeStart(range: UsageRange, now = new Date()): Date | undefined {
  if (range === "all") return undefined;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (range === "7d") start.setDate(start.getDate() - 6);
  if (range === "30d") start.setDate(start.getDate() - 29);
  return start;
}

/** Compares today's recorded estimate with the user's own reminder. Not a provider quota. */
export function spendAlert(todayUsd: number, limit: number | undefined): { todayUsd: number; limit: number; over: boolean } | undefined {
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) return undefined;
  const today = Number.isFinite(todayUsd) && todayUsd > 0 ? todayUsd : 0;
  return { todayUsd: today, limit, over: today >= limit };
}


export interface RecordedCall {
  at: string;
  model: string;
  harness: string;
  status: number;
  ms: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  costUsd: number | null;
  pricing: "subscription" | "unpriced" | "estimated" | "";
  route: "translate" | "passthrough";
  attempt: number | null;
  attempts: number | null;
  sessionId: string;
  dropped: number;
}

/** Numbers and routing labels only. Notes, key ids, and dropped tool names stay out. */
export function recordedCalls(entries: GatewayLogEntry[]): RecordedCall[] {
  return entries.flatMap(entry => {
    if (typeof entry.at !== "string" || typeof entry.model !== "string" || !Number.isSafeInteger(entry.status) || !Number.isFinite(entry.ms) || entry.ms < 0) return [];
    const pricing = entry.costNote === "subscription" ? "subscription" : entry.costNote === "unpriced" ? "unpriced" : entry.costUsd != null ? "estimated" : "";
    return [{
      at: entry.at,
      model: entry.model,
      harness: entry.harness ?? "",
      status: entry.status,
      ms: entry.ms,
      inputTokens: entry.inputTokens ?? null,
      outputTokens: entry.outputTokens ?? null,
      cachedTokens: entry.cachedTokens ?? null,
      costUsd: entry.costUsd ?? null,
      pricing,
      route: entry.route === "chat-translate" ? "translate" : "passthrough",
      attempt: entry.attempt ?? null,
      attempts: entry.attempts ?? null,
      sessionId: entry.sessionId ?? "",
      dropped: entry.dropped?.length ?? 0,
    }];
  });
}

export const RECENT_CALL_LIMIT = 30;

/** Newest calls in the range, with the same fields exports are allowed to show. */
export function recentCalls(entries: GatewayLogEntry[], limit = RECENT_CALL_LIMIT): RecordedCall[] {
  return recordedCalls(entries)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, Math.max(0, limit));
}

export function summarize(entries: GatewayLogEntry[], range: UsageRange, now = new Date()) {
  const totals = emptyTotals();
  const byProvider = new Map<string, Totals>();
  const byHarness = new Map<string, Totals>();
  const byKey = new Map<string, Totals>();
  const byDay = new Map<string, Totals>();
  const byModelDay = new Map<string, Totals>();
  for (const e of entries) {
    add(totals, e);
    const provider = e.providerId ?? e.model.split("/")[0] ?? "unknown";
    const harness = e.harness ?? "codex";
    const day = dayKey(e.at);
    const model = e.model.includes("/") ? e.model.slice(e.model.indexOf("/") + 1) : e.model;
    const groups: Array<[Map<string, Totals>, string]> = [[byProvider, provider], [byHarness, harness], [byDay, day], [byModelDay, `${day}\t${provider}\t${model}`]];
    // `<provider>#<key id>`, for the per-key view of a pool.
    if (e.keyId) groups.push([byKey, `${provider}#${e.keyId}`]);
    for (const [map, key] of groups) {
      let t = map.get(key);
      if (!t) map.set(key, (t = emptyTotals()));
      add(t, e);
    }
  }
  // A continuous run of days, so a chart has a slot for quiet days too.
  const days: Array<{ day: string } & Totals> = [];
  const start = rangeStart(range, now) ?? (entries[0] ? new Date(entries[0].at) : new Date(now));
  start.setHours(0, 0, 0, 0);
  for (const d = new Date(start); d <= now; d.setDate(d.getDate() + 1)) {
    const key = dayKey(d.toISOString());
    days.push({ day: key, ...(byDay.get(key) ?? emptyTotals()) });
  }
  return {
    range,
    totals,
    cacheHitRate: totals.inputTokens ? totals.cachedTokens / totals.inputTokens : null,
    byProvider: Object.fromEntries(byProvider),
    byHarness: Object.fromEntries(byHarness),
    byKey: Object.fromEntries(byKey),
    days,
    modelDays: [...byModelDay.entries()].map(([key, totals]) => {
      const [day = "", provider = "", model = ""] = key.split("\t");
      return { day, provider, model, ...totals };
    }),
    sessionCosts: Object.fromEntries([...entries.reduce((map, entry) => {
      if (!entry.sessionId) return map;
      map.set(entry.sessionId, (map.get(entry.sessionId) ?? 0) + (entry.costUsd ?? 0));
      return map;
    }, new Map<string, number>())]),
    sessionModels: Object.fromEntries([...entries.reduce((map, entry) => {
      if (!entry.sessionId || !entry.model) return map;
      const row = map.get(entry.sessionId) ?? new Map<string, { calls: number; errors: number; unmetered: number; inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number; harness?: string; mixed?: boolean }>();
      const current = row.get(entry.model) ?? { calls: 0, errors: 0, unmetered: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0 };
      current.calls += 1;
      if (entry.status >= 400) current.errors += 1;
      if (entry.inputTokens === undefined && entry.outputTokens === undefined) current.unmetered += 1;
      current.inputTokens += entry.inputTokens ?? 0;
      current.outputTokens += entry.outputTokens ?? 0;
      current.cachedTokens += entry.cachedTokens ?? 0;
      current.costUsd += entry.costUsd ?? 0;
      if (!current.mixed) {
        if (!current.harness) current.harness = entry.harness;
        else if (entry.harness && entry.harness !== current.harness) { current.harness = undefined; current.mixed = true; }
      }
      row.set(entry.model, current);
      map.set(entry.sessionId, row);
      return map;
    }, new Map<string, Map<string, { calls: number; errors: number; unmetered: number; inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number; harness?: string; mixed?: boolean }>>())].map(([id, models]) => [id, [...models.entries()].map(([model, totals]) => {
      const command = resumeCommand(totals.harness, model);
      return { model, calls: totals.calls, errors: totals.errors, unmetered: totals.unmetered, inputTokens: totals.inputTokens, outputTokens: totals.outputTokens, cachedTokens: totals.cachedTokens, costUsd: totals.costUsd, ...(command ? { resumeCommand: command } : {}) };
    })])),
    recentCalls: recentCalls(entries),
  };
}
