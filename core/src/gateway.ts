import { anthropicModelList, catalogModels, fromClaudeModelId } from "./catalog.ts";
import { keyLogFields, withKey } from "./keypool.ts";
import { sessionFromHeaders } from "./session-id.ts";
import { augmentedPreface, withChatInstruction, withResponsesInstruction } from "./instructions.ts";
import { clientModelOf, relayMapped } from "./model-map.ts";
import { ThinkFilter, finishVisibleChunk, prepareVisibleDelta, thinkModeOf } from "./think.ts";
import { requestPreface } from "./hooks.ts";
import { outboundProxy } from "./proxy-fetch.ts";
import { applyEffort, quirksFor, reasoningMemory, shapeChat, upstreamModelId, type Quirks } from "./quirks.ts";
import { agentOf } from "./gateway-chat.ts";
import { flatModelId, unflatModelId } from "./flat-id.ts";
import { modelEfforts } from "./model-efforts.ts";
import { liveMembers, poolOf } from "./pools.ts";
import { sendChat, sendResponses } from "./upstream-chat.ts";
import { helpBlindModel } from "./vision-help.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { SecretStore } from "./secrets.ts";
import type { Store } from "./store.ts";
import { type ChatRequest, ResponsesStream, responsesToChat } from "./translate.ts";
import type { GatewayLogEntry, Provider } from "./types.ts";
import { describeFailure, endpointUrl, sseData, upstreamHeaders } from "./upstream.ts";

type Json = Record<string, unknown>;

export interface GatewayDeps {
  store: Store;
  secrets: SecretStore;
  log: (entry: GatewayLogEntry) => void;
}

/** `<provider id>/<upstream model>`: the provider is everything before the first slash. */
export function resolveModel(store: Store, exposed: string): { provider: Provider; model: string } | undefined {
  // A pool stands for its first member wherever a single model is needed (validation, defaults); requests themselves are spread over the members by runWithPool.
  const pool = poolOf(store, exposed);
  if (pool) {
    const first = liveMembers(store, pool)[0];
    return first ? resolveModel(store, first) : undefined;
  }
  const named = canonicalModelId(store, exposed);
  const slash = named.indexOf("/");
  if (slash <= 0) {
    const matches = bareModelMatches(store, named);
    if (matches.length !== 1) return undefined;
    const only = matches[0]!;
    const provider = store.provider(only.providerId);
    return provider ? { provider, model: only.model } : undefined;
  }
  const provider = store.provider(named.slice(0, slash));
  const model = named.slice(slash + 1);
  return provider && model ? { provider, model } : undefined;
}

/** A model id with no provider. One catalog row is enough; several are left unresolved. */
function bareModelMatches(store: Store, exposed: string): Array<{ providerId: string; model: string }> {
  if (!exposed || exposed.includes("/") || exposed.includes("~")) return [];
  return store.catalog().filter(item => item.providerId !== "pool" && item.model === exposed);
}

/** What to tell a client when resolveModel found nothing. */
export function missingModelMessage(store: Store, exposed: string): string {
  const matches = bareModelMatches(store, exposed);
  if (matches.length > 1) {
    const names = matches.map(item => item.providerId + "/" + item.model).join(", ");
    return 'Model "' + exposed + '" is served by more than one provider: ' + names + '. Use "<provider>/<model>".';
  }
  return 'EasySwitch has no provider for model "' + exposed + '". Expected "<provider>/<model>".';
}

/**
 * MiniMax Code sends a catalog id with `~` where the slashes were, because its
 * model ref may contain only one slash. A listed model is restored exactly.
 * Anything else keeps the first `~` as the provider boundary.
 */
function canonicalModelId(store: Store, exposed: string): string {
  if (exposed.includes("/") || !exposed.includes("~")) return exposed;
  const matches = store.catalog().filter(item => flatModelId(`${item.providerId}/${item.model}`) === exposed);
  if (matches.length === 1) return `${matches[0]!.providerId}/${matches[0]!.model}`;
  return unflatModelId(exposed);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function errorBody(message: string, type = "easyswitch_error") {
  return { error: { message, type } };
}

/** OpenAI's list shape by default; Anthropic's ModelInfo list when Claude Code asks. */
/**
 * The thinking level for one call. What the user saved for the agent wins and is said in the
 * upstream's own way; without one, an agent's own request is passed on only to upstreams that
 * take Chat's `reasoning_effort`, so nothing changes for anyone who never touched the setting.
 */
export function applyThinking(chat: ChatRequest, store: Store, agent: string, requested: unknown, provider: Provider, quirks: Quirks): void {
  const style = provider.plan ? "effort" : provider.reasoningEffort === undefined ? quirks.reasoning : provider.reasoningEffort ? "effort" : "none";
  const saved = store.prefs(agent).effort;
  const has = modelEfforts(provider, chat.model);
  if (saved) applyEffort(chat, saved, style, has);
  else if (style === "effort") applyEffort(chat, requested, style, has);
}



/** Keep a client's model menu to the models it marked, when it marked any. */
export function applyModelShortlist(list: Json, shortlist: readonly string[], anthropic: boolean): Json {
  const wanted = new Set(shortlist.filter(item => item.includes("/")));
  if (wanted.size === 0) return list;
  const data = Array.isArray(list.data) ? list.data as Array<Record<string, unknown>> : [];
  const kept = data.filter(item => {
    const id = String(item.id ?? "");
    if (anthropic) {
      const qualified = fromClaudeModelId(id);
      return qualified ? wanted.has(qualified) : false;
    }
    if (id.includes("/")) return wanted.has(id);
    return wanted.has(String(item.owned_by ?? "") + "/" + id);
  });
  if (kept.length === 0) return list;
  if (!anthropic) return { ...list, data: kept };
  return { ...list, data: kept, first_id: kept[0]?.id ?? null, last_id: kept.at(-1)?.id ?? null };
}

export function listExposedModels(store: Store, anthropic = false): Json {
  const models = store.catalog();
  if (anthropic) return anthropicModelList(models);
  const qualified = models.map(m => ({ id: m.providerId + "/" + m.model, object: "model", owned_by: m.providerId }));
  const counts = new Map<string, number>();
  for (const m of models) {
    if (m.providerId === "pool" || m.model.includes("/")) continue;
    counts.set(m.model, (counts.get(m.model) ?? 0) + 1);
  }
  const taken = new Set(qualified.map(item => item.id));
  const modelNames = new Set(models.filter(m => m.providerId !== "pool").map(m => m.model));
  const aliases = models.flatMap(m => {
    if (m.model.includes("/") || taken.has(m.model)) return [];
    if (m.providerId === "pool") {
      if (modelNames.has(m.model)) return [];
      return [{ id: m.model, object: "model", owned_by: "pool" }];
    }
    if (counts.get(m.model) !== 1) return [];
    return [{ id: m.model, object: "model", owned_by: m.providerId }];
  });
  return { object: "list", data: [...qualified, ...aliases] };
}

export async function handleResponses(req: IncomingMessage, res: ServerResponse, rawBody: string, deps: GatewayDeps): Promise<void> {
  const started = performance.now();
  let body: Json;
  try {
    body = JSON.parse(rawBody) as Json;
  } catch {
    sendJson(res, 400, errorBody("request body is not JSON"));
    return;
  }
  const exposed = String(body.model ?? "");
  const replyAs = clientModelOf(req);
  const resolved = resolveModel(deps.store, exposed);
  if (!resolved) {
    sendJson(res, 404, errorBody(missingModelMessage(deps.store, exposed), "model_not_found"));
    return;
  }
  const { provider, model } = resolved;
  let visionNote: string | undefined;
  const finish = (status: number, note?: string, extra: Partial<GatewayLogEntry> = {}) =>
    deps.log({
      at: new Date().toISOString(), model: replyAs ?? exposed, providerId: provider.id, route: provider.route, harness: agentOf(req.headers.authorization, "codex"),
      ...(replyAs ? { mappedTo: exposed } : {}),
      sessionId: sessionFromHeaders(req.headers),
      status, ms: Math.round(performance.now() - started), ...([visionNote, note].filter(Boolean).join("；") ? { note: [visionNote, note].filter(Boolean).join("；") } : {}), ...extra,
    });

  const abort = new AbortController();
  const hooked = requestPreface(deps.store, agentOf(req.headers.authorization, "codex"), body);
  if (hooked.block) {
    sendJson(res, 400, errorBody(`请求被钩子「${hooked.block}」拦住，没有发出`));
    finish(400, "hook");
    return;
  }
  res.on("close", () => abort.abort());

  if (provider.route === "responses-native") {
    // The relay speaks Responses itself: forward the request untouched except
    // for the model name, and stream its bytes straight back.
    const forwarded: Json = { ...body, model: upstreamModelId(model) };
    // The thinking level saved for this agent is carried in the request's own `reasoning` field.
    const saved = deps.store.prefs(agentOf(req.headers.authorization, "codex")).effort;
    if (saved && modelEfforts(provider, model).includes(saved)) forwarded.reasoning = { ...((body.reasoning as Json | undefined) ?? {}), effort: saved };
    const { response: upstream, keyId, keyNote } = await withKey(deps.store, deps.secrets, provider, (apiKey, picked) =>
      sendResponses(provider, apiKey, withResponsesInstruction(forwarded, hooked.text), String(req.headers.accept ?? "text/event-stream"), abort.signal, outboundProxy(provider, picked), deps.store.settings().mask, deps.store.settings().paramRules));
    if (upstream instanceof Error) {
      sendJson(res, 502, errorBody(`upstream unreachable: ${upstream.message}`));
      finish(502, "unreachable");
      return;
    }
    res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "text/event-stream" });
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

  const helped = await helpBlindModel(deps, [exposed, replyAs ?? ""], body, "responses", abort.signal);
  if (helped.note) {
    visionNote = helped.note;
    body = helped.body;
  }
  const { chat, customTools, dropped, namespaced } = responsesToChat(body, model, { streamUsage: provider.streamUsage });
  const quirks = quirksFor(provider.baseUrl, model);
  applyThinking(chat, deps.store, agentOf(req.headers.authorization, "codex"), (body.reasoning as Json | undefined)?.effort, provider, quirks);
  shapeChat(chat, {
    quirks,
    ...(typeof body.prompt_cache_key === "string" ? { cacheKey: body.prompt_cache_key } : {}),
  });
  const { response: upstream, keyId, keyNote } = await withKey(deps.store, deps.secrets, provider, (apiKey, picked) =>
    sendChat(provider, apiKey, withChatInstruction(chat, hooked.text), abort.signal, outboundProxy(provider, picked), deps.store.settings().mask, deps.store.settings().paramRules));
  const droppedList = [...new Set(dropped)];
  const note = undefined;
  if (upstream instanceof Error) {
    sendJson(res, 502, errorBody(`upstream unreachable: ${upstream.message}`));
    finish(502, "unreachable");
    return;
  }
  if (!upstream.ok || !upstream.body) {
    // Keep the upstream status: Codex retries 429 and 5xx on its own.
    const detail = await describeFailure(upstream);
    sendJson(res, upstream.status || 502, errorBody(`upstream ${detail}`, "upstream_error"));
    finish(upstream.status, detail.slice(0, 120));
    return;
  }

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const stream = new ResponsesStream(replyAs ?? model, customTools, chunk => res.write(chunk), namespaced);
  const think = new ThinkFilter(thinkModeOf(deps.store.settings().think));
  stream.start();
  try {
    for await (const data of sseData(upstream.body)) {
      if (data === "[DONE]") break;
      let json: Json;
      try {
        json = JSON.parse(data) as Json;
      } catch {
        continue;
      }
      if (json.error) {
        stream.fail("upstream_error", JSON.stringify(json.error).slice(0, 300));
        res.end();
        finish(200, "upstream error mid-stream");
        return;
      }
      prepareVisibleDelta(think, json);
      stream.chunk(json);
    }
    const tail = finishVisibleChunk(think);
    if (tail) stream.chunk(tail);
    stream.finish();
    reasoningMemory.remember(stream.turn.callIds, stream.turn.reasoning);
    const usage = stream.usageSummary;
    finish(200, note, {
      ...(droppedList.length ? { dropped: droppedList } : {}),
      ...keyLogFields({ keyId, keyNote }),
      ...(usage ? { inputTokens: usage.input, outputTokens: usage.output, cachedTokens: usage.cached } : {}),
    });
  } catch (error) {
    stream.fail("stream_interrupted", String((error as Error).message ?? error));
    finish(200, "stream interrupted");
  }
  res.end();
}
