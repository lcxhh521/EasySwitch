import { join } from "node:path";
import { chatToResponses, responsesToChatResponse, shapePlanRequest } from "./responses-upstream.ts";
import { planTarget } from "./siwc.ts";
import { mimoChatUrl, mimoHeaders, mimoJwt, withMimoMarker } from "./mimo-free.ts";
import { dataDir } from "./paths.ts";
import type { ChatRequest } from "./translate.ts";
import type { Provider } from "./types.ts";
import { endpointUrl, upstreamHeaders } from "./upstream.ts";
import { proxyFetch } from "./proxy-fetch.ts";

const mimoStateDir = (): string => join(dataDir(), "mimo");

/**
 * The one place a Chat Completions request leaves for its provider. For almost every provider that is
 * `POST <base>/chat/completions`. A provider that is a ChatGPT plan only has the Responses API, so
 * the request is turned into a Responses request and the event stream that comes back into Chat
 * chunks; the handlers above never need to know the difference.
 */
export async function sendChat(provider: Provider, apiKey: string | undefined, payload: unknown, signal: AbortSignal, proxy?: string): Promise<Response | Error> {
  const via = proxy ?? provider.proxy;
  const chat = payload as ChatRequest;
  if (provider.mimoFree) {
    // The free tier wants its own marker and a bootstrapped JWT instead of a stored key.
    let jwt: string;
    try {
      jwt = await mimoJwt(mimoStateDir());
    } catch (error) {
      return new Response(JSON.stringify({ error: { message: `MiMo Free bootstrap failed: ${(error as Error).message}`, type: "api_error" } }), { status: 502, headers: { "content-type": "application/json" } });
    }
    return proxyFetch(mimoChatUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", accept: chat.stream ? "text/event-stream" : "application/json", ...mimoHeaders(jwt) },
      body: JSON.stringify(withMimoMarker(payload)),
      signal,
    }, via).catch((error: Error) => error);
  }
  if (provider.plan && provider.plan.kind !== "copilot") {
    const { body } = chatToResponses(chat);
    // The Codex backend refuses a request with no instructions.
    if (provider.plan.kind === "codex" && !body.instructions) body.instructions = "You are a helpful assistant.";
    const target = planTarget(provider.plan.kind, apiKey ?? "", "/responses");
    return proxyFetch(target.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...target.headers },
      body: JSON.stringify(body),
      signal,
    }, via).then(upstream => (upstream.ok ? responsesToChatResponse(upstream, { stream: chat.stream, model: chat.model }) : upstream)).catch((error: Error) => error);
  }
  return proxyFetch(endpointUrl(provider, "chat"), {
    method: "POST",
    headers: { "content-type": "application/json", accept: chat.stream ? "text/event-stream" : "application/json", ...upstreamHeaders(provider, apiKey) },
    body: JSON.stringify(payload),
    signal,
  }, via).catch((error: Error) => error);
}

/** A Responses request forwarded as it is, to a provider that speaks Responses (the ChatGPT plan, or a relay). */
export function sendResponses(provider: Provider, apiKey: string | undefined, body: Record<string, unknown>, accept: string, signal: AbortSignal, proxy?: string): Promise<Response | Error> {
  const via = proxy ?? provider.proxy;
  if (provider.plan && provider.plan.kind !== "copilot") {
    const shaped = shapePlanRequest(body).body;
    const target = planTarget(provider.plan.kind, apiKey ?? "", "/responses");
    return proxyFetch(target.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept, ...target.headers },
      body: JSON.stringify(shaped),
      signal,
    }, via).catch((error: Error) => error);
  }
  return proxyFetch(endpointUrl(provider, "responses"), {
    method: "POST",
    headers: { "content-type": "application/json", accept, ...upstreamHeaders(provider, apiKey) },
    body: JSON.stringify(body),
    signal,
  }, via).catch((error: Error) => error);
}
