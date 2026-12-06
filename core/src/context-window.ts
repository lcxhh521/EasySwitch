const MODEL = /^[a-z0-9][a-z0-9-]{0,40}\/[^\/\s]{1,80}$/;

export function contextFill(input: number | undefined, window: number | undefined): { contextWindow: number; contextPercent: number } | undefined {
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) return undefined;
  if (typeof window !== "number" || !Number.isInteger(window) || window < 1) return undefined;
  return { contextWindow: window, contextPercent: Math.min(999, Math.round((input / window) * 100)) };
}

export function normalizeContextWindows(value: unknown): { windows: Record<string, number> } | { error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "上下文窗口需要是列表" };
  const windows: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const model = key.trim();
    const tokens = Number(raw);
    if (!MODEL.test(model) || !Number.isInteger(tokens) || tokens < 1 || tokens > 2_000_000) return { error: "上下文窗口需要写成 来源/模型，以及 1 到 2000000 的整数" };
    windows[model] = tokens;
    if (Object.keys(windows).length > 40) return { error: "最多 40 个上下文窗口" };
  }
  return { windows };
}
