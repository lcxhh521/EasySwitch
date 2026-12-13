import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Provider } from "./types.ts";
import type { SecretStore } from "./secrets.ts";
import type { Store } from "./store.ts";

/**
 * Read providers the user already saved in Claude Code, Codex, or CC Switch.
 * Nothing is written back to those files. Keys stay out of the candidate list
 * and only move into the Keychain after the user picks a row.
 */
export interface LocalCandidate {
  id: string;
  origin: "claude" | "codex" | "cc-switch";
  name: string;
  baseUrl: string;
  skipReason?: string;
}
export interface LocalSource {
  claudeSettings?: string;
  codexConfig?: string;
  ccSwitch?: Array<{ id: string; appType: string; name: string; settings: string }>;
}
interface Found {
  id: string;
  origin: LocalCandidate["origin"];
  name: string;
  baseUrl: string;
  apiKey?: string;
  anthropic: boolean;
  skipReason?: string;
}
function unquote(raw: string): string {
  const text = raw.trim();
  if (text.startsWith("\"")) {
    let out = "";
    for (let i = 1; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "\\") { out += text[i + 1] ?? ""; i += 1; continue; }
      if (ch === "\"") break;
      out += ch;
    }
    return out;
  }
  return text.replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "");
}
function privateHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
  } catch {
    return true;
  }
}
function cleanBase(url: string): string {
  return url.replace(/\/chat\/completions\/?$/, "").replace(/\/+$/, "");
}
interface CodexTable { id: string; name?: string; baseUrl?: string; apiKey?: string }
function codexTables(text: string): { active?: string; tables: CodexTable[] } {
  let active: string | undefined;
  let current: CodexTable | undefined;
  const tables: CodexTable[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[model_providers\.(.+)]$/.exec(line);
    if (header) {
      const id = unquote(header[1] ?? "");
      current = { id };
      tables.push(current);
      continue;
    }
    if (line.startsWith("[")) { current = undefined; continue; }
    const kv = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1] ?? "";
    const value = unquote(kv[2] ?? "");
    if (!current && key === "model_provider") active = value;
    if (!current) continue;
    if (key === "base_url") current.baseUrl = value;
    else if (key === "name") current.name = value;
    else if (key === "api_key") current.apiKey = value;
  }
  return { active, tables };
}
function judge(found: Found): Found {
  if (found.skipReason) return found;
  if (!/^https?:\/\//.test(found.baseUrl)) return { ...found, skipReason: "地址缺失" };
  if (privateHost(found.baseUrl)) return { ...found, skipReason: "这是本机地址，不导入" };
  if (!found.apiKey) return { ...found, skipReason: "密钥不在配置文件里" };
  return found;
}
function claudeFound(id: string, origin: Found["origin"], name: string, text: string): Found | undefined {
  let json: unknown;
  try { json = JSON.parse(text); } catch { return undefined; }
  if (!json || typeof json !== "object") return undefined;
  const root = json as Record<string, unknown>;
  const env = (root.env && typeof root.env === "object" ? root.env : root) as Record<string, unknown>;
  const base = typeof env.ANTHROPIC_BASE_URL === "string" ? env.ANTHROPIC_BASE_URL : "";
  const key = typeof env.ANTHROPIC_AUTH_TOKEN === "string" ? env.ANTHROPIC_AUTH_TOKEN : typeof env.ANTHROPIC_API_KEY === "string" ? env.ANTHROPIC_API_KEY : undefined;
  if (!base && !key) return undefined;
  return judge({ id, origin, name, baseUrl: cleanBase(base), apiKey: key, anthropic: true });
}
function codexFound(prefix: string, origin: Found["origin"], text: string, sharedKey?: string): Found[] {
  const parsed = codexTables(text);
  return parsed.tables.map(table => judge({
    id: prefix + table.id,
    origin,
    name: table.name || table.id,
    baseUrl: cleanBase(table.baseUrl ?? ""),
    apiKey: table.apiKey ?? (parsed.active === table.id ? sharedKey : undefined),
    anthropic: false,
  }));
}
function ccSwitchFound(row: { id: string; appType: string; name: string; settings: string }): Found[] {
  const label = row.appType === "claude" ? "Claude" : row.appType === "codex" ? "Codex" : row.appType;
  const name = "CC Switch · " + label + " · " + (row.name || row.id);
  const id = "cc-switch:" + row.appType + ":" + row.id;
  let json: Record<string, unknown>;
  try { json = JSON.parse(row.settings) as Record<string, unknown>; } catch {
    return [judge({ id, origin: "cc-switch", name, baseUrl: "", apiKey: undefined, anthropic: false, skipReason: "配置读不出来" })];
  }
  if (row.appType === "claude" || (json.env && typeof json.env === "object")) {
    const one = claudeFound(id, "cc-switch", name, row.settings);
    return one ? [one] : [];
  }
  const auth = json.auth && typeof json.auth === "object" ? json.auth as Record<string, unknown> : {};
  const key = typeof auth.OPENAI_API_KEY === "string" ? auth.OPENAI_API_KEY : undefined;
  const config = typeof json.config === "string" ? json.config : "";
  if (!config) return [];
  return codexFound("cc-switch:" + row.appType + ":" + row.id + ":", "cc-switch", config, key).map(item => ({ ...item, name }));
}
export function localFound(source: LocalSource): Found[] {
  const out: Found[] = [];
  if (source.claudeSettings) {
    const one = claudeFound("claude", "claude", "Claude Code 里的自定义地址", source.claudeSettings);
    if (one) out.push(one);
  }
  if (source.codexConfig) out.push(...codexFound("codex:", "codex", source.codexConfig).map(item => ({ ...item, name: "Codex · " + item.name })));
  for (const row of source.ccSwitch ?? []) out.push(...ccSwitchFound(row));
  return out;
}
export function localCandidates(source: LocalSource): LocalCandidate[] {
  return localFound(source).map(item => ({ id: item.id, origin: item.origin, name: item.name, baseUrl: item.baseUrl, ...(item.skipReason ? { skipReason: item.skipReason } : {}) }));
}
function readText(path: string | undefined): string | undefined {
  if (!path) return undefined;
  try { return readFileSync(path, "utf8"); } catch { return undefined; }
}
function readCcSwitch(dbPath: string): LocalSource["ccSwitch"] {
  try {
    const script = [
      "import json, sqlite3, sys",
      "con = sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True)",
      "rows = con.execute('SELECT id, app_type, name, settings_config FROM providers').fetchall()",
      "json.dump([{'id': a, 'appType': b, 'name': c, 'settings': d} for a, b, c, d in rows], sys.stdout)",
    ].join("\n");
    const out = execFileSync("python3", ["-c", script, dbPath], { encoding: "utf8", timeout: 5000 });
    const rows = JSON.parse(out) as LocalSource["ccSwitch"];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}
export function readLocalSource(roots: { claude?: string; codex?: string; ccSwitch?: string } = {}): LocalSource {
  const home = homedir();
  return {
    claudeSettings: readText(roots.claude ?? join(home, ".claude", "settings.json")),
    codexConfig: readText(roots.codex ?? join(home, ".codex", "config.toml")),
    ccSwitch: readCcSwitch(roots.ccSwitch ?? join(home, ".cc-switch", "cc-switch.db")),
  };
}
export interface LocalImportResult {
  imported: Array<{ id: string; providerId: string }>;
  failed: Array<{ id: string; reason: string }>;
}
function slugFor(sourceId: string, store: Store): string {
  const taken = store.providers().map(provider => provider.id);
  const base = sourceId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "import";
  let slug = base;
  for (let n = 2; taken.includes(slug); n += 1) slug = base + "-" + n;
  return slug;
}
/** Imports only the ids the user checked. Keys go to the Keychain, never into state. */
export async function importLocal(
  chosen: readonly string[],
  source: LocalSource,
  store: Store,
  secrets: SecretStore,
  probe: (provider: Provider, apiKey?: string) => Promise<{ models: string[] }>,
): Promise<LocalImportResult> {
  const result: LocalImportResult = { imported: [], failed: [] };
  const found = localFound(source);
  for (const id of chosen) {
    const item = found.find(row => row.id === id);
    if (!item) { result.failed.push({ id, reason: "配置里已经没有这一项" }); continue; }
    if (item.skipReason || !item.apiKey) { result.failed.push({ id, reason: item.skipReason ?? "密钥不在配置文件里" }); continue; }
    const providerId = slugFor(id, store);
    const provider: Provider = {
      id: providerId,
      name: item.name,
      baseUrl: item.baseUrl,
      ...(item.anthropic ? { anthropicBaseUrl: item.baseUrl } : {}),
      models: [],
      route: "chat-translate",
      routePinned: false,
      streamUsage: true,
      createdAt: new Date().toISOString(),
    };
    try {
      await secrets.set(providerId, item.apiKey);
      try {
        const probed = await probe(provider, item.apiKey);
        if (probed.models.length) provider.models = probed.models;
      } catch { /* the source is still saved */ }
      if (!provider.defaultModel && provider.models[0]) provider.defaultModel = provider.models[0];
      store.upsertProvider(provider);
      result.imported.push({ id, providerId });
    } catch (error) {
      result.failed.push({ id, reason: String((error as Error).message ?? error) });
    }
  }
  return result;
}
