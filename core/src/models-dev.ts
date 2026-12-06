import type { Rates } from "./types.ts";

type ModelInfo = { limit?: { context?: unknown }; cost?: { input?: unknown; output?: unknown; cache_read?: unknown; cache_write?: unknown } };

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000 ? value : undefined;
}

function modelsOf(catalog: unknown, dev: string): Record<string, ModelInfo> | undefined {
  if (!catalog || typeof catalog !== "object") return undefined;
  const root = catalog as Record<string, unknown>;
  const provider = root[dev];
  const models = provider && typeof provider === "object" ? (provider as { models?: unknown }).models : root.models;
  if (!models || typeof models !== "object" || Array.isArray(models)) return undefined;
  return models as Record<string, ModelInfo>;
}

function findModel(models: Record<string, ModelInfo>, name: string): ModelInfo | undefined {
  if (models[name]) return models[name];
  const lower = name.toLowerCase();
  const key = Object.keys(models).find(item => item.toLowerCase() === lower);
  return key ? models[key] : undefined;
}

/** Fills only missing prices and context windows for models this provider already lists. */
export function modelsDevSupplements(
  catalog: unknown,
  dev: string,
  providerId: string,
  models: readonly string[],
  prices: Record<string, Rates>,
  windows: Record<string, number>,
): { prices: Record<string, Rates>; windows: Record<string, number>; filled: string[] } | { error: string } {
  const table = modelsOf(catalog, dev);
  if (!table) return { error: "这份目录里没有这个来源" };
  const nextPrices: Record<string, Rates> = {};
  const nextWindows: Record<string, number> = {};
  const filled: string[] = [];
  for (const model of models) {
    const info = findModel(table, model);
    if (!info) continue;
    let changed = false;
    const context = info.limit?.context;
    const key = `${providerId}/${model}`;
    if (typeof context === "number" && Number.isInteger(context) && context >= 1 && context <= 2_000_000 && windows[key] === undefined) {
      nextWindows[key] = context;
      changed = true;
    }
    const input = asNumber(info.cost?.input);
    const output = asNumber(info.cost?.output);
    if (!prices[model] && input !== undefined && output !== undefined) {
      nextPrices[model] = { input, output, cacheRead: asNumber(info.cost?.cache_read) ?? 0, cacheWrite: asNumber(info.cost?.cache_write) ?? 0 };
      changed = true;
    }
    if (changed) filled.push(model);
  }
  return { prices: nextPrices, windows: nextWindows, filled };
}
