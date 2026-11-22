/** Pasted provider-link import. Only data parsing and explicitly confirmed local storage. */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { SecretStore } from "./secrets.ts";
import type { Store } from "./store.ts";
import type { ApiProtocol, Provider } from "./types.ts";
import { newProviderUnavailable } from "./preset-availability.ts";
import { isMimoFree } from "./mimo-free.ts";

const PREFIXES = ["magpie://import?", "https://usemagpie.ai/import#"];
const MAX_LINK = 16_384;
const TTL = 5 * 60_000;
const LINK_PROTOCOLS = [["chat", "chat"], ["responses", "responses"], ["anthropic", "messages"], ["gemini", "gemini"]] as const;
const FIELDS = new Set<string>(["name", "key", "models", ...LINK_PROTOCOLS.map(([field]) => field)]);
const unsafeText = /[\p{Cc}\p{Cf}\p{Cs}]/u;
const tokenLike = /(?:sk-|gh[pousr]_|github_pat_|es-session-|AIza)[A-Za-z0-9_-]{8,}/i;

export class ConfigLinkError extends Error {
  readonly status: number;
  constructor(status = 400) {
    super(status === 409 ? "预览已失效，请重新粘贴并预览。" : "链接格式、地址、凭据或参数不支持。");
    this.status = status;
  }
}
const invalid = (): never => { throw new ConfigLinkError(); };
function decode(value: string): string {
  try { return decodeURIComponent(value.replace(/\+/g, " ")); } catch { return invalid(); }
}
function checkKey(value: unknown): string {
  if (typeof value !== "string" || !/^[!-~]{1,4096}$/.test(value)
    || /^(?:es-session-|sk-ant-oat|gh[pousr]_|github_pat_|eyJ[^.]+\.[^.]+\.|\$\{|\$\(|`)/i.test(value)) return invalid();
  return value;
}

function endpoint(value: string): string {
  // Preserve path semantics: no query, userinfo, encoded path, placeholders,
  // dot navigation, or protocol URL disguised using URL's lenient parser.
  const parts = /^https?:\/\/([a-z0-9.:[\]-]+)(\/[a-z0-9._~/-]*)?$/i.exec(value);
  if (!parts || (parts[2] ?? "").split("/").some(segment => segment === "." || segment === "..")) return invalid();
  let url: URL;
  try { url = new URL(value); } catch { return invalid(); }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(parts[1]!.replace(/:\d+$/, "").toLowerCase())) return invalid();
  if (!url.hostname || url.username || url.password || url.search || url.hash) return invalid();
  const base = url.href.replace(/\/+$/, "");
  if (newProviderUnavailable({ baseUrl: base }) || isMimoFree({ baseUrl: base })) return invalid();
  return base;
}

type LinkStore = Pick<Store, "provider" | "upsertProvider" | "removeProvider" | "credentialRevision">;
type Shape = { name: string; baseUrl: string; anthropicBaseUrl?: string; models: string[]; endpoints: Array<{ protocol: ApiProtocol; url: string }>; key?: string };
function bindKeyToMetadata(shape: Shape, key?: string): void {
  const values = [shape.name, ...shape.models, ...shape.endpoints.map(({url}) => url)];
  if (values.some(value => tokenLike.test(value) || key && value.toLowerCase().includes(key.toLowerCase()))) invalid();
}
export function parseConfigLink(raw: unknown): Shape {
  if (typeof raw !== "string" || raw.length > MAX_LINK || unsafeText.test(raw)) return invalid();
  const link = raw.trim();
  const prefix = PREFIXES.find(candidate => link.startsWith(candidate));
  if (!prefix) return invalid();
  const query = link.slice(prefix.length);
  if (!query || /[#\s]/.test(query)) return invalid();
  const values = new Map<string, string>();
  for (const pair of query.split("&")) {
    const equal = pair.indexOf("=");
    if (equal < 1) return invalid();
    const field = decode(pair.slice(0, equal)), value = decode(pair.slice(equal + 1));
    if (!FIELDS.has(field) || values.has(field) || !value || unsafeText.test(value)) return invalid();
    values.set(field, value);
  }
  const name = values.get("name")?.trim();
  if (!name || name.length > 160 || /[%<>]/.test(name)) return invalid();
  const models = values.get("models")?.split(",").map(id => id.trim()) ?? [];
  if (models.length > 100 || models.some(id => !/^[a-z0-9][a-z0-9._:/-]{0,191}$/i.test(id)) || new Set(models).size !== models.length) return invalid();
  const endpoints = LINK_PROTOCOLS.flatMap(([field, protocol]) => {
    const value = values.get(field);
    return value ? [{protocol, url: endpoint(value)}] : [];
  });
  if (!endpoints.length || new Set(endpoints.map(({url}) => new URL(url).origin)).size !== 1) return invalid();
  const primary = new Set(endpoints.filter(e => e.protocol !== "messages").map(e => e.url));
  // EasySwitch has one base for Chat/Responses/Gemini and one separate Messages base.
  if (primary.size > 1) return invalid();
  const anthropicBaseUrl = endpoints.find(e => e.protocol === "messages")?.url;
  const baseUrl = [...primary][0] ?? anthropicBaseUrl!;
  const key = values.has("key") ? checkKey(values.get("key")) : undefined;
  const shape: Shape = {name, baseUrl, ...(anthropicBaseUrl ? {anthropicBaseUrl} : {}), models, endpoints, ...(key ? {key} : {})};
  bindKeyToMetadata(shape, key);
  return shape;
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))) return invalid();
  return value as Record<string, unknown>;
}

export class ConfigLinkImport {
  #auth = randomBytes(32);
  #previews = new Map<string, { expires: number; hash: string }>();
  #store: LinkStore;
  #secrets: SecretStore;
  #now: () => number;
  constructor(store: LinkStore, secrets: SecretStore, now = Date.now) {
    this.#store = store; this.#secrets = secrets; this.#now = now;
  }
  #hash(link: string): string { return createHmac("sha256", this.#auth).update(link).digest("hex"); }
  preview(input: unknown) {
    const {link} = fields(input, ["link"]);
    const {name, models, endpoints, key} = parseConfigLink(link);
    const now = this.#now();
    for (const [id, entry] of this.#previews) if (entry.expires <= now) this.#previews.delete(id);
    if (this.#previews.size >= 16) this.#previews.delete(this.#previews.keys().next().value!);
    const previewId = randomUUID();
    this.#previews.set(previewId, {expires: now + TTL, hash: this.#hash(link as string)});
    return {previewId, name, models, endpoints, keyIncluded: key !== undefined};
  }
  cancel(input: unknown): {ok: true} {
    const {previewId} = fields(input, ["previewId"]);
    if (typeof previewId !== "string") return invalid();
    this.#previews.delete(previewId);
    return {ok: true};
  }
  async commit(input: unknown): Promise<{providerId: string} | {rolledBack: boolean}> {
    const {previewId, link, apiKey} = fields(input, ["previewId", "link", "apiKey"]);
    const entry = typeof previewId === "string" ? this.#previews.get(previewId) : undefined;
    const now = this.#now();
    if (typeof previewId !== "string" || !entry || entry.expires <= now || typeof link !== "string" || link.length > MAX_LINK || entry.hash !== this.#hash(link)) throw new ConfigLinkError(409);
    const parsed = parseConfigLink(link);
    if (parsed.key && apiKey !== undefined) return invalid();
    const key = parsed.key ?? checkKey(apiKey);
    bindKeyToMetadata(parsed, key);
    this.#previews.delete(previewId); // Consume before the first await; retry requires a new preview.
    const id = `link-${randomUUID()}`;
    const protocols = parsed.endpoints.map(e => e.protocol);
    const provider: Provider = {
      id, name: parsed.name, baseUrl: parsed.baseUrl, models: parsed.models,
      ...(parsed.models.length ? {defaultModel: parsed.models[0]!} : {}),
      protocols, route: protocols.includes("responses") ? "responses-native" : "chat-translate", routePinned: true,
      ...(parsed.anthropicBaseUrl ? {anthropicBaseUrl: parsed.anthropicBaseUrl, messagesRoute: "anthropic-native"} : {}),
      streamUsage: true, off: true, createdAt: new Date(now).toISOString(),
    };
    if (this.#store.provider(id)) throw new ConfigLinkError(409);
    let publishing = false;
    try {
      // The server's SecretStore advances the authorization revision synchronously
      // before invoking the backend. Capture our new revision before yielding.
      const writing = this.#secrets.set(id, key);
      const revision = this.#store.credentialRevision(id);
      await writing;
      if (this.#store.provider(id) || this.#store.credentialRevision(id) !== revision) throw new ConfigLinkError(409);
      publishing = true;
      this.#store.upsertProvider(provider);
      return {providerId: id};
    } catch {
      try {
        const current = this.#store.provider(id);
        if (current) {
          if (!publishing || JSON.stringify(current) !== JSON.stringify(provider)) return {rolledBack: false};
          this.#store.removeProvider(id);
        }
        const revision = this.#store.credentialRevision(id), existing = await this.#secrets.get(id);
        if (this.#store.provider(id) || this.#store.credentialRevision(id) !== revision) return {rolledBack: false};
        if (existing === undefined) return {rolledBack: true};
        if (existing !== key) return {rolledBack: false};
        await this.#secrets.delete(id);
        return {rolledBack: true};
      } catch { return {rolledBack: false}; }
    }
  }
}
