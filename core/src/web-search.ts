/**
 * Web search for augmented sessions.
 * The key lives in the secret store. Production calls only Tavily's official
 * endpoint. A loopback http URL is accepted so tests can stand in for it.
 * Nothing here records the key or the query.
 */

export const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
export const TAVILY_EXTRACT_URL = "https://api.tavily.com/extract";
export const WEB_SEARCH_SECRET = "tool:web-search";

const MAX_QUERY = 400;
const MAX_RESULTS = 5;
const MAX_CONTENT = 500;
const MAX_EXTRACT = 4_000;
const MAX_BODY = 200_000;

export interface SearchHit {
  title: string;
  url: string;
  content: string;
}

export function webSearchKeyAllowed(value: string): boolean {
  return value.length >= 8 && value.length <= 200 && /^[A-Za-z0-9._-]+$/.test(value);
}

/** Test override only. Anything that is not loopback http is ignored. */
export function loopbackSearchUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:") return undefined;
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return undefined;
    if (url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

export function searchEndpoint(override = process.env.EASYSWITCH_WEB_SEARCH_URL): string {
  return loopbackSearchUrl(override) ?? TAVILY_SEARCH_URL;
}

/** Same test override as search, but the path is always /extract. */
export function extractEndpoint(override = process.env.EASYSWITCH_WEB_SEARCH_URL): string {
  const loop = loopbackSearchUrl(override);
  if (!loop) return TAVILY_EXTRACT_URL;
  const url = new URL(loop);
  url.pathname = "/extract";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function httpUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.toString().slice(0, 500);
  } catch {
    return undefined;
  }
}

function publicHttpUrl(value: string): string | undefined {
  const raw = httpUrl(value);
  if (!raw) return undefined;
  const url = new URL(raw);
  if (url.username || url.password) return undefined;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return undefined;
  if (host.includes(":")) {
    const ipv6 = host.split("%")[0] ?? host;
    if (ipv6 === "::1" || ipv6 === "::" || ipv6.startsWith("fc") || ipv6.startsWith("fd") || ipv6.startsWith("fe80")) return undefined;
    return raw;
  }
  const parts = host.split(".").map(part => Number(part));
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return raw;
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return undefined;
  return raw;
}

async function postJson(apiKey: string, endpoint: string, body: unknown, fetchImpl: typeof fetch, label: "search" | "extract"): Promise<unknown> {
  if (!apiKey) throw new Error(`${label} failed`);
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(`${label} failed`);
  }
  if (!response.ok) throw new Error(`${label} failed (${response.status})`);
  const raw = await response.text();
  if (raw.length > MAX_BODY) throw new Error(`${label} failed`);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label} failed`);
  }
}

export async function searchWeb(apiKey: string, query: string, endpoint = TAVILY_SEARCH_URL, fetchImpl: typeof fetch = fetch): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q || q.length > MAX_QUERY) throw new Error("search query must be 1-400 characters");
  const parsed = await postJson(apiKey, endpoint, { query: q, max_results: MAX_RESULTS, search_depth: "basic" }, fetchImpl, "search");
  const results = parsed && typeof parsed === "object" && Array.isArray((parsed as { results?: unknown }).results) ? (parsed as { results: unknown[] }).results : [];
  const hits: SearchHit[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const title = String((item as { title?: unknown }).title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const url = httpUrl(String((item as { url?: unknown }).url ?? "").trim());
    const content = String((item as { content?: unknown }).content ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_CONTENT);
    if (!title || !url) continue;
    hits.push({ title, url, content });
    if (hits.length >= MAX_RESULTS) break;
  }
  return hits;
}

export async function extractWeb(apiKey: string, pageUrl: string, endpoint = TAVILY_EXTRACT_URL, fetchImpl: typeof fetch = fetch): Promise<{ url: string; content: string }> {
  const url = publicHttpUrl(pageUrl);
  if (!url) throw new Error("extract url must be a public http or https page");
  const parsed = await postJson(apiKey, endpoint, { urls: [url], extract_depth: "basic", format: "markdown" }, fetchImpl, "extract");
  const results = parsed && typeof parsed === "object" && Array.isArray((parsed as { results?: unknown }).results) ? (parsed as { results: unknown[] }).results : [];
  const first = results.find(item => item && typeof item === "object");
  const content = first ? String((first as { raw_content?: unknown }).raw_content ?? "").trim().slice(0, MAX_EXTRACT) : "";
  const returned = first ? publicHttpUrl(String((first as { url?: unknown }).url ?? "")) : undefined;
  return { url: returned ?? url, content };
}

export function formatSearchHits(hits: SearchHit[]): string {
  if (!hits.length) return "No results.";
  return hits.map((hit, index) => `${index + 1}. ${hit.title}\n${hit.url}${hit.content ? `\n${hit.content}` : ""}`).join("\n\n");
}

export function formatExtract(page: { url: string; content: string }): string {
  return page.content ? `${page.url}\n${page.content}` : "No content.";
}

export function searchFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "search query must be 1-400 characters" || message === "extract url must be a public http or https page") return message;
  if (/^(search|extract) failed \([1-5][0-9]{2}\)$/.test(message)) return message;
  return message.startsWith("extract") ? "extract failed" : "search failed";
}
