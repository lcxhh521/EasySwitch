/**
 * Web search for augmented sessions.
 * The key lives in the secret store. Production calls only Tavily's official
 * endpoint. A loopback http URL is accepted so tests can stand in for it.
 * Nothing here records the key or the query.
 */

export const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
export const WEB_SEARCH_SECRET = "tool:web-search";

const MAX_QUERY = 400;
const MAX_RESULTS = 5;
const MAX_CONTENT = 500;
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

function httpUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.toString().slice(0, 500);
  } catch {
    return undefined;
  }
}

export async function searchWeb(apiKey: string, query: string, endpoint = TAVILY_SEARCH_URL, fetchImpl: typeof fetch = fetch): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q || q.length > MAX_QUERY) throw new Error("search query must be 1-400 characters");
  if (!apiKey) throw new Error("search failed");
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ query: q, max_results: MAX_RESULTS, search_depth: "basic" }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("search failed");
  }
  if (!response.ok) throw new Error(`search failed (${response.status})`);
  const raw = await response.text();
  if (raw.length > MAX_BODY) throw new Error("search failed");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("search failed");
  }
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

export function formatSearchHits(hits: SearchHit[]): string {
  if (!hits.length) return "No results.";
  return hits.map((hit, index) => `${index + 1}. ${hit.title}\n${hit.url}${hit.content ? `\n${hit.content}` : ""}`).join("\n\n");
}

export function searchFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "search query must be 1-400 characters" || /^search failed \([1-5][0-9]{2}\)$/.test(message)) return message;
  return "search failed";
}
