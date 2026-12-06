import { join } from "node:path";
import { chatToResponses, responsesToChatResponse, shapePlanRequest } from "./responses-upstream.ts";
import { planTarget } from "./siwc.ts";
import { mimoChatUrl, mimoHeaders, mimoJwt, withMimoMarker } from "./mimo-free.ts";
import { dataDir } from "./paths.ts";
import type { ChatRequest } from "./translate.ts";
import type { Provider } from "./types.ts";
import { endpointUrl, upstreamHeaders } from "./upstream.ts";
import { proxyFetch } from "./proxy-fetch.ts";
import { maskBlockedResponse, maskText, restoreResponse, type MaskRule } from "./mask.ts";
import { applyParamRules, type ParamRule } from "./param-rules.ts";


async function sendPrepared(url: string, headers: Record<string, string>, raw: string, signal: AbortSignal, via: string | undefined, mask?: readonly MaskRule[]): Promise<Response | Error> {
  const masked = maskText(raw, mask);
  if (masked.blocked) return maskBlockedResponse();
  try {
    const upstream = await proxyFetch(url, { method: "POST", headers, body: masked.text, signal }, via);
    if (!upstream.ok) return upstream;
    return restoreResponse(upstream, masked.vault, mask);
  } catch (error) {
    return error as Error;
  }
}

const mimoStateDir = (): string => join(dataDir(), "mimo");

/**
 * The one place a Chat Completions request leaves for its provider. For almost every provider that is
 * `POST <base>/chat/completions`. A provider that is a ChatGPT plan only has the Responses API, so
 * the request is turned into a Responses request and the event stream that comes back into Chat
 * chunks; the handlers above never need to know the difference.
 */
export async function sendChat(provider: Provider, apiKey: string | undefined, payload: unknown, signal: AbortSignal, proxy?: string, mask?: readonly MaskRule[], rules?: readonly ParamRule[]): Promise<Response | Error> {
  const via = proxy ?? provider.proxy;
  payload = applyParamRules(payload, rules);
  const chat = payload as ChatRequest;
  if (provider.mimoFree) {
    // The free tier wants its own marker and a bootstrapped JWT instead of a stored key.
    let jwt: string;
    try {
      jwt = await mimoJwt(mimoStateDir());
    } catch (error) {
      return new Response(JSON.stringify({ error: { message: `MiMo Free bootstrap failed: ${(error as Error).message}`, type: "api_error" } }), { status: 502, headers: { "content-type": "application/json" } });
    }
    return sendPrepared(mimoChatUrl(), { "content-type": "application/json", accept: chat.stream ? "text/event-stream" : "application/json", ...mimoHeaders(jwt) }, JSON.stringify(withMimoMarker(payload)), signal, via, mask);
  }
  if (provider.plan && provider.plan.kind !== "copilot") {
    const { body } = chatToResponses(chat);
    // The Codex backend refuses a request with no instructions.
    if (provider.plan.kind === "codex" && !body.instructions) body.instructions = "You are a helpful assistant.";
    const target = planTarget(provider.plan.kind, apiKey ?? "", "/responses");
    return sendPrepared(target.url, { "content-type": "application/json", accept: "text/event-stream", ...target.headers }, JSON.stringify(body), signal, via, mask).then(upstream => (upstream instanceof Error || !upstream.ok ? upstream : responsesToChatResponse(upstream, { stream: chat.stream, model: chat.model })));
  }
  return sendPrepared(endpointUrl(provider, "chat"), { "content-type": "application/json", accept: chat.stream ? "text/event-stream" : "application/json", ...upstreamHeaders(provider, apiKey) }, JSON.stringify(payload), signal, via, mask);
}

/** A Responses request forwarded as it is, to a provider that speaks Responses (the ChatGPT plan, or a relay). */
export function sendResponses(provider: Provider, apiKey: string | undefined, body: Record<string, unknown>, accept: string, signal: AbortSignal, proxy?: string, mask?: readonly MaskRule[], rules?: readonly ParamRule[]): Promise<Response | Error> {
  const via = proxy ?? provider.proxy;
  body = applyParamRules(body, rules);
  if (provider.plan && provider.plan.kind !== "copilot") {
    const shaped = shapePlanRequest(body).body;
    const target = planTarget(provider.plan.kind, apiKey ?? "", "/responses");
    return sendPrepared(target.url, { "content-type": "application/json", accept, ...target.headers }, JSON.stringify(shaped), signal, via, mask);
  }
  return sendPrepared(endpointUrl(provider, "responses"), { "content-type": "application/json", accept, ...upstreamHeaders(provider, apiKey) }, JSON.stringify(body), signal, via, mask);
}
