import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";

/** An http proxy URL with no user or password, or undefined when the value is empty or not allowed. */
export function normalizeProxy(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" || url.username || url.password || !url.hostname) return undefined;
  url.hash = "";
  url.search = "";
  return url.toString();
}

/** The key's proxy wins; otherwise the source's. Neither is a secret. */
export function outboundProxy(provider: { proxy?: string; keys?: Array<{ id: string; proxy?: string }> }, keyId?: string): string | undefined {
  const key = keyId ? provider.keys?.find(item => item.id === keyId) : undefined;
  return normalizeProxy(key?.proxy) ?? normalizeProxy(provider.proxy);
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const list = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [key, value] of list) if (value !== undefined) out[key] = String(value);
  return out;
}

function toResponse(incoming: IncomingMessage): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) for (const item of value) headers.append(key, item);
  }
  const body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
  return new Response(body, { status: incoming.statusCode ?? 502, statusText: incoming.statusMessage, headers });
}

function connectTunnel(proxy: URL, host: string, port: number, signal: AbortSignal): Promise<import("node:net").Socket> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: proxy.hostname,
      port: proxy.port || 80,
      method: "CONNECT",
      path: `${host}:${port}`,
      headers: { Host: `${host}:${port}` },
    });
    const fail = (error: Error) => {
      req.destroy();
      reject(error);
    };
    if (signal.aborted) { fail(new Error("aborted")); return; }
    signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true });
    req.once("error", fail);
    req.once("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`proxy connect ${response.statusCode ?? 0}`));
        return;
      }
      resolve(socket);
    });
    req.end();
  });
}

/** Fetch through an optional http proxy. No proxy uses the normal fetch. */
export async function proxyFetch(url: string, init: RequestInit = {}, proxy?: string): Promise<Response> {
  const normalized = normalizeProxy(proxy);
  if (!normalized) return fetch(url, init);
  const target = new URL(url);
  const via = new URL(normalized);
  const method = init.method ?? "GET";
  const headers = headerRecord(init.headers);
  const signal = init.signal ?? AbortSignal.timeout(60_000);
  const body = typeof init.body === "string" ? init.body : init.body == null ? undefined : String(init.body);
  if (target.protocol === "http:") {
    return await new Promise((resolve, reject) => {
      const req = http.request({
        host: via.hostname,
        port: via.port || 80,
        method,
        path: target.toString(),
        headers: { ...headers, Host: target.host },
        signal,
      }, incoming => resolve(toResponse(incoming)));
      req.once("error", reject);
      if (body) req.write(body);
      req.end();
    });
  }
  const socket = await connectTunnel(via, target.hostname, Number(target.port || 443), signal);
  return await new Promise((resolve, reject) => {
    const req = https.request({
      host: target.hostname,
      port: Number(target.port || 443),
      method,
      path: `${target.pathname}${target.search}`,
      headers,
      servername: target.hostname,
      createConnection: () => socket,
      signal,
    }, incoming => resolve(toResponse(incoming)));
    req.once("error", error => {
      socket.destroy();
      reject(error);
    });
    if (body) req.write(body);
    req.end();
  });
}

