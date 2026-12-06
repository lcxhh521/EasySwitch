export interface ParamRule {
  path: string;
  op: "set" | "delete";
  value?: string | number | boolean | null;
}

const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,2}$/;
const BLOCKED = new Set(["authorization", "api_key", "apikey", "api-key", "headers", "x-api-key"]);

export function paramPathAllowed(path: string): boolean {
  return PATH.test(path) && path.split(".").every(part => !BLOCKED.has(part.toLowerCase()));
}

export function normalizeParamRule(item: unknown): { rule: ParamRule } | { error: string } {
  if (!item || typeof item !== "object") return { error: "参数规则无效" };
  const raw = item as { path?: unknown; op?: unknown; value?: unknown };
  const path = String(raw.path ?? "").trim();
  if (!paramPathAllowed(path)) return { error: "参数路径无效，也不能改鉴权字段" };
  if (raw.op === "delete") return { rule: { path, op: "delete" } };
  if (raw.op !== "set") return { error: "参数操作需要是 set 或 delete" };
  const value = raw.value;
  if (typeof value === "string") {
    if (value.length > 200) return { error: "参数值最多 200 个字符" };
    return { rule: { path, op: "set", value } };
  }
  if (typeof value === "number" && Number.isFinite(value)) return { rule: { path, op: "set", value } };
  if (typeof value === "boolean" || value === null) return { rule: { path, op: "set", value } };
  return { error: "参数值只能是文字、数字、是非或空" };
}

/** Rewrites a JSON body. Auth-shaped paths are ignored. The input is not mutated. */
export function applyParamRules<T>(body: T, rules: readonly ParamRule[] | undefined): T {
  if (!rules?.length || !body || typeof body !== "object") return body;
  const clone = structuredClone(body) as Record<string, unknown>;
  for (const rule of rules) {
    if (!paramPathAllowed(rule.path)) continue;
    const parts = rule.path.split(".");
    let cursor: Record<string, unknown> | undefined = clone;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const key = parts[i] ?? "";
      const next = cursor?.[key];
      if (rule.op === "delete" && (!next || typeof next !== "object" || Array.isArray(next))) { cursor = undefined; break; }
      if (!next || typeof next !== "object" || Array.isArray(next)) {
        const created: Record<string, unknown> = {};
        if (cursor) cursor[key] = created;
        cursor = created;
        continue;
      }
      cursor = next as Record<string, unknown>;
    }
    if (!cursor) continue;
    const leaf = parts[parts.length - 1] ?? "";
    if (rule.op === "delete") delete cursor[leaf];
    else cursor[leaf] = rule.value ?? null;
  }
  return clone as T;
}
