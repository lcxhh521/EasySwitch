import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { AnthropicStream, chatToMessage, estimateTokens, messagesToChat } from "./anthropic.ts";
import type { GatewayDeps } from "./gateway.ts";
import type { GatewayLogEntry } from "./types.ts";
import { fromClaudeModelId } from "./catalog.ts";
import { createHash } from "node:crypto";
import { keyLogFields, withKey } from "./keypool.ts";
import { sessionFromHeaders } from "./session-id.ts";
import { augmentedPreface, withMessagesInstruction } from "./instructions.ts";
import { clientModelOf, relayMapped } from "./model-map.ts";
import { ThinkFilter, applyThinkMessage, finishVisibleChunk, prepareVisibleDelta, thinkModeOf } from "./think.ts";
import { applyParamRules } from "./param-rules.ts";
import { hookEffect, hooksFor, userText } from "./hooks.ts";
import { outboundProxy, proxyFetch } from "./proxy-fetch.ts";
import { maskBlockedResponse, maskText, restoreResponse } from "./mask.ts";
import { quirksFor, reasoningDelta, reasoningMemory, shapeChat, upstreamModelId } from "./quirks.ts";
import { applyThinking, missingModelMessage, resolveModel } from "./gateway.ts";
import { sendChat } from "./upstream-chat.ts";
import { helpBlindModel } from "./vision-help.ts";
import { forwardNative, isNativeClaude } from "./claude-native.ts";
import { agentOf } from "./gateway-chat.ts";
import { anthropicHeaders } from "./probe.ts";
import { describeFailure, endpointUrl, sseData, upstreamHeaders } from "./upstream.ts";

type Json = Record<string, unknown>;

/** Claude-only request fields a third-party Messages endpoint would choke on, or should not see. */
const CLAUDE_ONLY_FIELDS = ["safeguards", "context_management", "output_config", "metadata"] as const;

function anthropicError(res: ServerResponse, status: number, type: string, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type, message } }));
}

export async function handleCountTokens(req: IncomingMessage, res: ServerResponse, rawBody: string, deps: GatewayDeps): Promise<void> {
  let body: Json = {};
  try { body = JSON.parse(rawBody) as Json; } catch { /* estimate from nothing */ }
  const asked = String(body.model ?? "");
  if (isNativeClaude(asked) && !resolveModel(deps.store, fromClaudeModelId(asked) ?? asked)) {
    await forwardNative(req, res, req.url ?? "/v1/messages/count_tokens", rawBody, asked, () => {});
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ input_tokens: estimateTokens(body) }));
}

export async function handleMessages(req: IncomingMessage, res: ServerResponse, rawBody: string, deps: GatewayDeps): Promise<void> {
  const started = performance.now();
  let body: Json;
  try {
    body = JSON.parse(rawBody) as Json;
  } catch {
    anthropicError(res, 400, "invalid_request_error", "request body is not JSON");
    return;
  }
  // The /model menu hands back es-claude ids; logs and errors use the plain name.
  const asked = String(body.model ?? "");
  const exposed = fromClaudeModelId(asked) ?? asked;
  const replyAs = clientModelOf(req);
  body = withMessagesInstruction(body, augmentedPreface(deps.store, agentOf(req.headers.authorization, "claude")));
  const resolved = resolveModel(deps.store, exposed);
  if (!resolved && isNativeClaude(asked)) {
    await forwardNative(req, res, req.url ?? "/v1/messages", rawBody, asked, deps.log);
    return;
  }
  if (!resolved) {
    anthropicError(res, 404, "not_found_error", missingModelMessage(deps.store, exposed));
    return;
  }
  const effect = hookEffect(hooksFor(deps.store, agentOf(req.headers.authorization, "claude")), userText(body));
  const { provider, model } = resolved;
  const route = provider.messagesRoute ?? "chat-translate";
  let visionNote: string | undefined;
  const finish = (status: number, note?: string, extra: Partial<GatewayLogEntry> = {}) =>
    deps.log({
      at: new Date().toISOString(), model: replyAs ?? exposed, providerId: provider.id, route, harness: agentOf(req.headers.authorization, "claude"),
      ...(replyAs ? { mappedTo: exposed } : {}),
      sessionId: sessionFromHeaders(req.headers),
      status, ms: Math.round(performance.now() - started), ...([visionNote, note].filter(Boolean).join("；") ? { note: [visionNote, note].filter(Boolean).join("；") } : {}), ...extra,
    });
  const abort = new AbortController();
  if (effect.block) {
    anthropicError(res, 400, "invalid_request_error", `请求被钩子「${effect.block}」拦住，没有发出`);
    finish(400, "hook");
    return;
  }
  if (effect.note) body = withMessagesInstruction(body, effect.note);
  res.on("close", () => abort.abort());

  if (route === "anthropic-native") {
    const forwarded: Json = { ...body, model: upstreamModelId(model) };
    for (const field of CLAUDE_ONLY_FIELDS) delete forwarded[field];
    const thinking = forwarded.thinking as Json | undefined;
    if (thinking && thinking.type !== "enabled") delete forwarded.thinking;
    const { response: upstream, keyId, keyNote } = await withKey(deps.store, deps.secrets, provider, (apiKey, picked) =>
      Promise.resolve().then(async () => {
        const masked = maskText(JSON.stringify(applyParamRules(forwarded, deps.store.settings().paramRules)), deps.store.settings().mask);
        if (masked.blocked) return maskBlockedResponse();
        const upstream = await proxyFetch(endpointUrl(provider, "messages"), {
          method: "POST",
          headers: { ...anthropicHeaders(apiKey, provider), accept: req.headers.accept ?? "application/json" },
          body: masked.text,
          signal: abort.signal,
        }, outboundProxy(provider, picked)).catch((error: Error) => error);
        if (upstream instanceof Error || !upstream.ok) return upstream;
        return restoreResponse(upstream, masked.vault, deps.store.settings().mask);
      }));
    if (upstream instanceof Error) {
      anthropicError(res, 502, "api_error", `upstream unreachable: ${upstream.message}`);
      finish(502, "unreachable");
      return;
    }
    res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" });
    if (replyAs) {
      res.on("finish", () => finish(upstream.status, undefined, keyLogFields({ keyId, keyNote })));
      await relayMapped(upstream, res, replyAs);
      return;
    }
    if (upstream.body) Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream).pipe(res);
    else res.end();
    res.on("finish", () => finish(upstream.status, undefined, keyLogFields({ keyId, keyNote })));
    return;
  }

  const helped = await helpBlindModel(deps, [exposed, replyAs ?? ""], body, "anthropic", abort.signal);
  if (helped.note) {
    visionNote = helped.note;
    body = helped.body;
  }
  const { chat, dropped } = messagesToChat(body, model, { streamUsage: provider.streamUsage });
  const sessionKey = typeof (body.metadata as Json | undefined)?.user_id === "string"
    ? createHash("sha256").update(String((body.metadata as Json).user_id)).digest("hex").slice(0, 32)
    : undefined;
  const quirks = quirksFor(provider.baseUrl, model);
  applyThinking(chat, deps.store, agentOf(req.headers.authorization, "claude"), (body.output_config as Json | undefined)?.effort, provider, quirks);
  shapeChat(chat, { quirks, ...(sessionKey ? { cacheKey: sessionKey } : {}) });
  const send = (payload: unknown, apiKey?: string, picked?: string): Promise<Response | Error> => sendChat(provider, apiKey, payload, abort.signal, outboundProxy(provider, picked), deps.store.settings().mask, deps.store.settings().paramRules);

  let { response: upstream, keyId, keyNote } = await withKey(deps.store, deps.secrets, provider, (apiKey, picked) => send(chat, apiKey, picked));
  const droppedList = [...new Set(dropped)];
  let note: string | undefined;
  if (!(upstream instanceof Error) && upstream.status === 400 && chat.max_tokens !== undefined) {
    // Claude Code asks for 32k output tokens; many chat models cap lower and
    // reject the request outright. Retry once and let the provider decide.
    await upstream.body?.cancel();
    const { max_tokens: _dropped, ...rest } = chat;
    upstream = await send(rest);
    note = "max_tokens 超出模型上限，已去掉后重试";
  }
  if (upstream instanceof Error) {
    anthropicError(res, 502, "api_error", `upstream unreachable: ${upstream.message}`);
    finish(502, "unreachable");
    return;
  }
  if (!upstream.ok || !upstream.body) {
    const detail = await describeFailure(upstream);
    // 429 and 5xx keep their status so Claude Code's own retry logic applies.
    const type = upstream.status === 429 ? "rate_limit_error" : upstream.status >= 500 ? "api_error" : "invalid_request_error";
    anthropicError(res, upstream.status || 502, type, `upstream ${detail}`);
    finish(upstream.status, detail.slice(0, 120));
    return;
  }

  if (!chat.stream) {
    const json = (await upstream.json()) as Json;
    const upstreamMessage = ((json.choices as Json[] | undefined)?.[0]?.message ?? {}) as Json;
    reasoningMemory.remember(
      (Array.isArray(upstreamMessage.tool_calls) ? upstreamMessage.tool_calls as Json[] : []).map(c => String(c.id)),
      reasoningDelta(upstreamMessage),
    );
    applyThinkMessage(upstreamMessage, thinkModeOf(deps.store.settings().think));
    const message = chatToMessage(json, replyAs ?? model);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(message));
    const u = message.usage as { input_tokens: number; output_tokens: number; cache_read_input_tokens: number };
    finish(200, note, {
      ...(droppedList.length ? { dropped: droppedList } : {}),
      ...keyLogFields({ keyId, keyNote }),
      inputTokens: u.input_tokens, outputTokens: u.output_tokens, cachedTokens: u.cache_read_input_tokens,
    });
    return;
  }

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const stream = new AnthropicStream(replyAs ?? model, chunk => res.write(chunk));
  const think = new ThinkFilter(thinkModeOf(deps.store.settings().think));
  stream.start();
  try {
    for await (const data of sseData(upstream.body)) {
      if (data === "[DONE]") break;
      let json: Json;
      try { json = JSON.parse(data) as Json; } catch { continue; }
      if (json.error) {
        stream.fail(JSON.stringify(json.error).slice(0, 300));
        res.end();
        finish(200, "upstream error mid-stream");
        return;
      }
      prepareVisibleDelta(think, json);
      stream.chunk(json);
    }
    const tail = finishVisibleChunk(think);
    if (tail) stream.chunk(tail);
    stream.finishStream();
    reasoningMemory.remember(stream.turn.callIds, stream.turn.reasoning);
    const usage = stream.usageSummary;
    finish(200, note, {
      ...(droppedList.length ? { dropped: droppedList } : {}),
      ...keyLogFields({ keyId, keyNote }),
      ...(usage ? { inputTokens: usage.input, outputTokens: usage.output, cachedTokens: usage.cached } : {}),
    });
  } catch (error) {
    stream.fail(String((error as Error).message ?? error));
    finish(200, "stream interrupted");
  }
  res.end();
}
