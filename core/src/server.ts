import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCodexCatalog } from "./catalog.ts";
import { handleChatgpt, handleChatgptUpgrade, isChatgptPath } from "./chatgpt-gateway.ts";
import { handleChatCompletions } from "./gateway-chat.ts";
import { GEMINI_PATH, handleGemini, listGeminiModels } from "./gateway-gemini.ts";
import { handleMcp, mcpEndpoint, type McpDeps } from "./mcp.ts";
import { applyModelShortlist, handleResponses, listExposedModels, resolveModel } from "./gateway.ts";
import { handleCountTokens, handleMessages } from "./gateway-messages.ts";
import { augmentedSessions, claudeCapabilities, claudeLoggedIn, findClaude, findCodex, launchInTerminal, sessionDetails } from "./launch.ts";
import { rangeStart, recordedCalls, spendAlert, summarize, type Ledger, type UsageRange } from "./ledger.ts";
import { iconForBaseUrl, PRESETS } from "./presets.ts";
import { nameFromUrl, parsePaste } from "./import-parse.ts";
import { describeImport } from "./import-summary.ts";
import { importFromOpencodex, opencodexCandidates } from "./opencodex-import.ts";
import { importLocal, localCandidates, readLocalSource } from "./local-import.ts";
import { AGENTS, detectAgents, type DetectedAgent } from "./agents.ts";
import { commandLine, effortsOf, hasLauncher, LAUNCHERS, materialize, newSessionDir, runHeadless, type LaunchSpec } from "./agent-launch.ts";
import { catalogModels } from "./catalog.ts";
import { accessToken, apiBase, beginCodexSignIn, beginCopilotSignIn, beginSignIn, codexBase, copilotDefaultBase, copilotHeaders, listCopilotModels, listModels as listPlanModels, signOut, type SiwcAccount } from "./siwc.ts";
import { pickKey, setPlanToken } from "./keypool.ts";
import { sendChat } from "./upstream-chat.ts";
import { intentChoice, textOfChat } from "./intent.ts";
import { nativeModels } from "./claude-native.ts";
import { isMimoFree } from "./mimo-free.ts";
import { discoverEfforts } from "./efforts.ts";
import { levelsForAgentAndModel, modelEfforts } from "./model-efforts.ts";
import { liveMembers, modelOfBody, poolEfforts, poolOf, recordSpeed, recordUsage, rememberSessionMember, routeModel, runWithPool, withModel } from "./pools.ts";
import { sessionFromHeaders } from "./session-id.ts";
import { normalizeProxy } from "./proxy-fetch.ts";
import { decryptBackup, encryptBackup, type BackupFile } from "./backup.ts";
import { previewBackup } from "./backup-preview.ts";
import { mappedModel, rememberClientModel, type ModelMap } from "./model-map.ts";
import { normalizeParamRule, type ParamRule } from "./param-rules.ts";
import { exportOtlp, otlpUrlAllowed } from "./otlp.ts";
import { contextFill, normalizeContextWindows } from "./context-window.ts";
import { modelsDevSupplements } from "./models-dev.ts";
import { stopWake, syncWake } from "./wake.ts";
import { WEB_SEARCH_SECRET, webSearchKeyAllowed } from "./web-search.ts";
import { clientDecision, clientHash, clientId, clientToken, clientWindows, startOfMonth } from "./client-keys.ts";
import type { ClientAccess } from "./types.ts";
import { mcpForAgent, normalizeMcp } from "./mcp-library.ts";
import type { SavedMcp } from "./types.ts";
import { instructionText, withChatInstruction, withMessagesInstruction, withResponsesInstruction } from "./instructions.ts";
import type { Instruction, RequestHook, Skill, Subagent } from "./types.ts";
import { TaskBook, type Task } from "./tasks.ts";
import { agentFromAuth, sessionToken } from "./gateway-chat.ts";
import { chatgptStatus, gatewayBase, prepareLauncher, restartChatgpt } from "./chatgpt.ts";
import { costOf, ratesFor } from "./pricing/cost.ts";
import { accountCommandLine, clearResting, createAccount, isResting, markResting, pickAccount, touch as touchAccount } from "./accounts.ts";
import { resumeCommand } from "./resume-command.ts";
import { keySecretId, newKeyId } from "./keypool.ts";
import { nativeFiles } from "./native.ts";
import { listModels, probeProvider } from "./probe.ts";
import type { SecretStore } from "./secrets.ts";
import { profileLine, slugify, type Store } from "./store.ts";
import { expandUrl, UnresolvedPlaceholder } from "./upstream.ts";
import type { Account, DisplaySettings, GatewayLogEntry, Harness, Provider, ProviderRoute } from "./types.ts";

type Json = Record<string, unknown>;

const VERSION = "0.0.1";
const MAX_BODY = 32 * 1024 * 1024;
const WEB_DIR = fileURLToPath(new URL("../../web/", import.meta.url));
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

export interface ServerDeps {
  /** How a sign-in page is shown to the user (default: the system browser). Tests play the browser themselves. */
  openUrl?: (url: string) => Promise<void>;
  store: Store;
  secrets: SecretStore;
  port: number;
  /** Durable usage ledger; tests leave it out and usage comes from memory. */
  ledger?: Ledger;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Stamps an estimated cost on a finished call, using the price in force right now. */
export function priceEntry(store: Store, entry: GatewayLogEntry): void {
  const provider = entry.providerId ? store.provider(entry.providerId) : undefined;
  if (!provider || entry.inputTokens === undefined || entry.outputTokens === undefined) return;
  if (provider.billing === "subscription") {
    entry.costNote = "subscription";
    return;
  }
  const model = entry.model.slice(entry.model.indexOf("/") + 1);
  const priced = ratesFor(provider, model);
  if (!priced) {
    entry.costNote = "unpriced";
    return;
  }
  entry.costUsd = costOf(priced.rates, { input: entry.inputTokens, output: entry.outputTokens, cached: entry.cachedTokens ?? 0 });
}

let agentCache: { at: number; list: DetectedAgent[] } | undefined;

async function runOpen(appPath: string): Promise<void> {
  await promisify(execFile)("open", [appPath]);
}

function publicAccount(a: Account) {
  return { ...a, resting: isResting(a) };
}

function publicProvider(p: Provider, hasKey: boolean, usedBy: Harness[] = []) {
  // Key metadata is public inside the console; the secrets themselves never leave the Keychain.
  const keys = (p.keys ?? []).map(({ id, label, enabled, addedAt, lastUsedAt, restUntil, lastError, proxy }) =>
    ({ id, label, enabled, addedAt, ...(lastUsedAt ? { lastUsedAt } : {}), ...(restUntil ? { restUntil } : {}), ...(lastError ? { lastError } : {}), ...(normalizeProxy(proxy) ? { proxy: normalizeProxy(proxy) } : {}) }));
  const sample = p.defaultModel ?? p.models[0];
  const priced = sample ? ratesFor(p, sample) : undefined;
  return {
    ...p, hasKey, ...(keys.length ? { keys } : {}), icon: p.icon ?? iconForBaseUrl(p.baseUrl, p.name), usedBy,
    ...(sample ? { priceSample: { model: sample, ...(priced ? { rates: priced.rates, source: priced.source } : {}) } } : {}),
  };
}


/** Which model an interactive launch uses. Several models and no choice is a prompt, not a silent pick. */
export function modelForLaunch(input: {
  requested?: string;
  binding?: { providerId: string; model: string };
  models: Array<{ providerId: string; model: string }>;
  keepLogin: boolean;
}): { model: string } | { error: string } {
  if (input.requested) return { model: input.requested };
  if (input.binding) return { model: input.binding.providerId + "/" + input.binding.model };
  if (input.keepLogin) return { model: "" };
  const only = input.models.length === 1 ? input.models[0] : undefined;
  if (only) return { model: only.providerId + "/" + only.model };
  if (input.models.length === 0) return { error: "还没有可用的模型：先在「模型来源」里添加一个" };
  return { error: "有多个模型。先到客户端页选一个，再启动。" };
}

export function createEasySwitchServer(deps: ServerDeps): Server {
  const { store, secrets, port, ledger } = deps;
  const log: GatewayLogEntry[] = [];
  /** The log writer for one try: inside a pool it also says which pool and which try this is. */
  const logFor = (ctx?: { pool: string; attempt: number; attempts: number; reason?: string }, client?: string) => (entry: GatewayLogEntry) =>
    pushLog({ ...entry, ...(client ? { client } : {}), ...(ctx ? { pool: ctx.pool, attempt: ctx.attempt, attempts: ctx.attempts, ...(ctx.reason ? { poolReason: ctx.reason } : {}) } : {}) });
  const pushLog = (entry: GatewayLogEntry) => {
    priceEntry(store, entry);
    log.unshift(entry);
    log.length = Math.min(log.length, 100);
    if (entry.pool && entry.status < 400) {
      recordSpeed(entry.model, entry.ms);
      recordUsage(entry.model, (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0));
      if (entry.sessionId) rememberSessionMember(entry.pool, entry.sessionId, entry.model);
    }
    ledger?.append(entry);
    const otlp = store.settings().otlpUrl;
    if (otlp) void exportOtlp(otlp, entry);
    console.log(`[gateway] ${entry.status} ${entry.route} ${entry.model} ${entry.ms}ms${entry.note ? ` (${entry.note})` : ""}`);
  };
  async function askIntent(judge: string, prompt: string): Promise<string | undefined> {
    const slash = judge.indexOf("/");
    if (slash <= 0) return undefined;
    const provider = store.provider(judge.slice(0, slash));
    const model = judge.slice(slash + 1);
    if (!provider || !model || model.includes("/")) return undefined;
    try {
      const picked = await pickKey(secrets, provider);
      const result = await sendChat(provider, picked.apiKey, { model, stream: false, messages: [{ role: "user", content: prompt }], max_tokens: 16 }, AbortSignal.timeout(8000));
      if (result instanceof Error || !result.ok) return undefined;
      return textOfChat(await result.text());
    } catch {
      return undefined;
    }
  }
  function admitClient(req: IncomingMessage, res: ServerResponse): { name?: string } | undefined {

    const raw = req.headers["x-easyswitch-client"];
    const token = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    if (!token) return {};
    const found = store.clients().find(item => item.tokenHash === clientHash(token));
    if (!found) { json(res, 401, { error: "不认识这个客户端" }); return; }
    let entries = log;
    if (ledger) { try { entries = ledger.read(startOfMonth()); } catch { entries = log; } }
    const decision = clientDecision(found, clientWindows(entries, found.name));
    if (!decision.ok) { json(res, 429, { error: decision.error }); return; }
    return { name: found.name };
  }
  function publicClients() {
    let entries = log;
    if (ledger) { try { entries = ledger.read(startOfMonth()); } catch { entries = log; } }
    return store.clients().map(item => {
      const usage = clientWindows(entries, item.name);
      return {
        id: item.id, name: item.name, createdAt: item.createdAt,
        ...(item.dailyTokens !== undefined ? { dailyTokens: item.dailyTokens } : {}),
        ...(item.dailyUsd !== undefined ? { dailyUsd: item.dailyUsd } : {}),
        ...(item.weeklyTokens !== undefined ? { weeklyTokens: item.weeklyTokens } : {}),
        ...(item.weeklyUsd !== undefined ? { weeklyUsd: item.weeklyUsd } : {}),
        ...(item.monthlyTokens !== undefined ? { monthlyTokens: item.monthlyTokens } : {}),
        ...(item.monthlyUsd !== undefined ? { monthlyUsd: item.monthlyUsd } : {}),
        tokens: usage.day.tokens, usd: usage.day.usd,
        weekTokens: usage.week.tokens, weekUsd: usage.week.usd,
        monthTokens: usage.month.tokens, monthUsd: usage.month.usd,
      };
    });
  }
  /** The executable for an agent: the two built-ins have their own finders, the rest come from detection. */
  async function agentBinary(id: string): Promise<string | undefined> {
    if (id === "codex") return findCodex();
    if (id === "claude") return findClaude();
    const found = (agentCache?.list ?? (agentCache = { at: Date.now(), list: await detectAgents() }).list).find(a => a.id === id);
    return found?.installed && found.where && !found.where.endsWith(".app") ? found.where : undefined;
  }

  const tasks = new TaskBook(store.dir);

  /** Hands a task to an agent: records it, runs it headlessly in the background, records how it ended. */
  async function startTask(id: string, input: { task: string; model?: string; cwd?: string; effort?: string; depth: number; from: string }): Promise<{ task: Task; done: Promise<Task> }> {
    const bin = await agentBinary(id);
    if (!bin) throw new Error(`没有找到 ${id} 的命令`);
    const b = store.binding(id);
    // A model is never a dead end: the one asked for, else the agent's own, else the first one EasySwitch serves.
    const first = store.catalog()[0];
    const model = input.model ?? (b ? `${b.providerId}/${b.model}` : first ? `${first.providerId}/${first.model}` : "");
    if (!model || !resolveModel(store, model)) throw new Error("还没有可用的模型：先在「模型来源」里添加一个");
    const wanted = input.effort ?? store.prefs(id).effort;
    const effort = wanted && (await levelsFor(id, model)).includes(wanted) ? wanted : undefined;
    const { task, signal } = tasks.start({ agent: id, model, from: input.from, task: input.task, ...(input.cwd ? { cwd: input.cwd } : {}), ...(effort ? { effort } : {}) });
    const done = runHeadless(id, { bin, port, model, task: input.task, stateDir: store.dir, tiers: tiersFor(id), claudeCaps: claudeCapabilities(store.catalog()), extraMcp: mcpForAgent(store, id), ...(effort ? { effort } : {}) }, { depth: input.depth, attachMcp: store.settings().agentCalls, signal, ...(input.cwd ? { cwd: input.cwd } : {}) })
      .then(r => tasks.finish(task.id, r)!)
      .catch(error => tasks.finish(task.id, { exitCode: null, output: String((error as Error).message ?? error), timedOut: false })!);
    return { task, done };
  }

  /** The levels the installed program itself reports (asked once, remembered), else the launcher's fallback. */
  async function levelsOf(id: string): Promise<string[] | undefined> {
    await discoverEfforts(id, await agentBinary(id));
    return effortsOf(id);
  }

  /** The levels an agent can offer for a model: the agent's own, that the model has too. */
  async function levelsFor(id: string, model?: string): Promise<string[]> {
    const own = await levelsOf(id);
    const pool = model ? poolOf(store, model) : undefined;
    const resolved = model ? resolveModel(store, model) : undefined;
    // A pool can only offer what all its members have.
    const has = pool ? poolEfforts(store, pool) : resolved ? modelEfforts(resolved.provider, resolved.model) : undefined;
    // An agent with no levels of its own offers whatever its model has.
    return own === undefined ? (has ?? []) : levelsForAgentAndModel(own, has);
  }

  /** The agent's saved extra models that still exist, by tier id. */
  function tiersFor(id: string): Record<string, string> {
    const known = new Set((LAUNCHERS[id]?.tiers ?? []).map(t => t.id));
    return Object.fromEntries(Object.entries(store.prefs(id).tiers ?? {}).filter(([tier, name]) => known.has(tier) && resolveModel(store, name)));
  }

  /** The interactive command for an agent on EasySwitch, for one launch: the Terminal button and the `es` command both use it. */
  async function interactiveSpec(id: string, opts: { model?: string; effort?: string }): Promise<{ spec: LaunchSpec; sessionDir: string; model: string; name: string } | { error: string; status: number }> {
    const launcher = LAUNCHERS[id];
    const known = AGENTS.find(a => a.id === id);
    const bin = await agentBinary(id);
    if (!known || !launcher?.interactive) return { status: 409, error: "这个 agent 还没有接入交互启动" };
    if (!bin) return { status: 404, error: "没有检测到这个 agent 的命令" };
    const b = store.binding(id);
    // Claude Code keeps the user's own login when it has one: Claude's own models stay in the menu, and with no model chosen it starts on its usual default.
    const keepLogin = id === "claude" && store.settings().claudeNative && await claudeLoggedIn();
    const picked = modelForLaunch({ ...(opts.model ? { requested: opts.model } : {}), ...(b ? { binding: b } : {}), models: store.catalog(), keepLogin });
    if ("error" in picked) return { status: 409, error: picked.error };
    const model = picked.model;
    if (model && !resolveModel(store, model)) return { status: 409, error: "还没有可用的模型：先在「模型来源」里添加一个" };
    const wanted = opts.effort ?? store.prefs(id).effort;
    const effort = wanted && (await levelsFor(id, model || undefined)).includes(wanted) ? wanted : undefined;
    const tiers = tiersFor(id);
    const sessionDir = newSessionDir();
    const token = sessionToken(id);
    const catalog = id === "codex" ? await writeCodexCatalog(bin, store.dir, store.providers(), { models: store.catalog() }) : undefined;
    const spec = launcher.interactive({ bin, port, model, token, sessionDir, stateDir: store.dir, tiers, claudeCaps: claudeCapabilities(store.catalog()), extraMcp: mcpForAgent(store, id), ...(keepLogin ? { keepLogin } : {}), ...(catalog ? { catalog } : {}), ...(effort ? { effort } : {}), ...(store.settings().agentCalls ? { mcp: mcpEndpoint(port, token, 0) } : {}) });
    materialize(spec, sessionDir);
    return { spec, sessionDir, model, name: known.name };
  }

  // ---- ChatGPT plan ("Continue with ChatGPT"): accounts, sign-in in progress, the provider each account becomes
  const siwcStore = store.siwcStorage();
  setPlanToken(async provider => {
    try {
      return await accessToken({ storage: siwcStore, secrets }, provider.plan!.accountId);
    } catch (error) {
      // The gateway answers with a plain reason instead of calling OpenAI with nothing.
      throw new Error(String((error as Error).message));
    }
  });
  let planSignIn: { status: "waiting" | "done" | "error"; url: string; userCode?: string; message?: string; cancel: () => void } | undefined;

  /** Makes sure the account has a provider, and brings its models (and each model's own levels) up to date. */
  async function syncPlanProvider(account: SiwcAccount): Promise<Provider> {
    let provider = store.providers().find(p => p.plan?.accountId === account.id);
    const kind = account.kind === "codex" ? "codex" : account.kind === "copilot" ? "copilot" : "chatgpt";
    const token = account.planUsage ? await accessToken({ storage: siwcStore, secrets }, account.id) : "";
    const refreshed = siwcStore.accounts().find(a => a.id === account.id) ?? account;
    const copilotBase = (refreshed.endpoint ?? copilotDefaultBase()).replace(/\/+$/, "");
    const models = !token ? [] : kind === "copilot" ? await listCopilotModels(token, copilotBase) : await listPlanModels(token, kind);
    const name = kind === "copilot" ? `GitHub Copilot · ${account.label}` : `ChatGPT 订阅 · ${account.label}`;
    if (!provider) {
      provider = {
        id: slugify(name, [...store.providers().map(p => p.id), "pool"]), name,
        baseUrl: kind === "codex" ? codexBase() : kind === "copilot" ? copilotBase : apiBase(), models: [],
        // A Copilot account speaks Chat Completions, so it goes through the ordinary translation path with fixed client headers.
        route: kind === "copilot" ? "chat-translate" : "responses-native", routePinned: true,
        streamUsage: kind === "copilot", billing: "subscription", plan: { kind, accountId: account.id },
        ...(kind === "copilot" ? { wire: { headers: copilotHeaders() } } : {}),
        icon: kind === "copilot" ? "github-copilot-color" : "openai", createdAt: new Date().toISOString(),
      };
    }
    provider.name = name;
    if (kind === "copilot") provider.baseUrl = copilotBase;
    if (models.length) {
      provider.models = models.map(m => m.slug);
      provider.defaultModel = provider.defaultModel && provider.models.includes(provider.defaultModel) ? provider.defaultModel : provider.models[0];
      provider.modelEfforts = Object.fromEntries(models.filter(m => m.efforts).map(m => [m.slug, m.efforts!]));
    }
    store.upsertProvider(provider);
    return provider;
  }

  const mcpDeps: McpDeps = {
    store, secrets, log: pushLog,
    async agents() {
      const out: Array<{ id: string; name: string; model?: string }> = [];
      for (const a of AGENTS) {
        if (!LAUNCHERS[a.id]?.headless || !(await agentBinary(a.id))) continue;
        const b = store.binding(a.id);
        out.push({ id: a.id, name: a.name, ...(b ? { model: `${b.providerId}/${b.model}` } : {}) });
      }
      return out;
    },
    async run(id, input) {
      const { done } = await startTask(id, input);
      const t = await done;
      return { exitCode: t.exitCode ?? null, output: t.output ?? "", timedOut: t.status === "timeout", model: t.model };
    },
  };
  // A test that asks for port 0 learns the real one only after listen(); both spellings are allowed.
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowBoundPort = (bound: number | undefined): void => {
    if (bound) { allowedHosts.add(`127.0.0.1:${bound}`); allowedHosts.add(`localhost:${bound}`); }
  };

  /** Adds a provider, lists models, then probes with the best model available. */
  async function addAndProbe(input: { name: string; baseUrl: string; apiKey: string; anthropicBaseUrl?: string; afterAdd?: () => string[] | void }): Promise<Provider> {
    const { name, baseUrl, apiKey } = input;
    if (!name || !/^https?:\/\//.test(baseUrl)) throw new Error("需要名称和以 http(s):// 开头的地址");
    const provider: Provider = {
      id: slugify(name, [...store.providers().map(p => p.id), "pool"]),
      name, baseUrl, models: [], route: "chat-translate", routePinned: false, streamUsage: true,
      // The free tier has no key: its JWT is bootstrapped per call (see mimo-free.ts).
      ...(isMimoFree({ baseUrl }) ? { mimoFree: true } : {}),
      ...(input.anthropicBaseUrl ? { anthropicBaseUrl: input.anthropicBaseUrl } : {}),
      createdAt: new Date().toISOString(),
    };
    if (apiKey) await secrets.set(provider.id, apiKey);
    const { models } = provider.mimoFree ? { models: ["mimo-auto"] } : await listModels(provider, apiKey || undefined).catch(() => ({ models: [] as string[] }));
    provider.models = models;
    store.upsertProvider(provider);
    const model = provider.defaultModel ?? provider.models[0] ?? "";
    if (model) {
      try {
        const apiKeyNow = await secrets.get(provider.id);
        const { report, models: probed, streamUsage } = await probeProvider(provider, apiKeyNow, model);
        if (probed.length) provider.models = probed;
        provider.defaultModel = model;
        provider.probe = report;
        provider.streamUsage = streamUsage;
        if (!provider.routePinned) provider.route = report.recommendedRoute;
        if (report.recommendedMessagesRoute) provider.messagesRoute = report.recommendedMessagesRoute;
        store.upsertProvider(provider);
      } catch {
        // Probe failures are surfaced in the UI, not fatal to the import.
      }
    }
    input.afterAdd?.();
    return provider;
  }

  /** Binds harnesses that have no model yet; harnesses already bound are left alone. */
  function attachFreeHarnesses(providerId: string): Harness[] {
    const provider = store.provider(providerId);
    const model = provider?.defaultModel ?? provider?.models[0];
    if (!provider || !model) return [];
    const attached: Harness[] = [];
    for (const harness of ["codex", "claude"] as const) {
      if (store.binding(harness)) continue;
      store.setBinding({ harness, providerId: provider.id, model });
      attached.push(harness);
    }
    return attached;
  }

  /** One human sentence about what the import did. */
  function importSummary(provider: Provider, parsed: { apiKey?: string }): string {
    const attached: Array<"codex" | "claude"> = [];
    let boundModel = "";
    for (const harness of ["codex", "claude"] as const) {
      const binding = store.binding(harness);
      if (binding?.providerId !== provider.id) continue;
      attached.push(harness);
      if (!boundModel) boundModel = binding.model;
    }
    const probe = !provider.probe ? "none" : provider.probe.checks.every(c => c.status !== "fail") ? "pass" : "fail";
    return describeImport({ name: provider.name, models: provider.models, hasKey: Boolean(parsed.apiKey), probe, attached, ...(boundModel ? { boundModel } : {}) });
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? "GET";
    // A custom header forces a CORS preflight, which we never answer, so other
    // web pages cannot drive this API even though it listens on loopback.
    if (method !== "GET" && req.headers["x-easyswitch"] !== "1") {
      json(res, 403, { error: "missing x-easyswitch header" });
      return;
    }
    const body = method === "GET" ? {} : ((JSON.parse((await readBody(req)) || "{}")) as Json);

    if (method === "GET" && path === "/api/state") {
      const bound = store.allBindings();
      const providers = await Promise.all(store.providers().map(async p =>
        publicProvider(p, Boolean(await secrets.get(p.id)), bound.filter(b => b.providerId === p.id).map(b => b.harness))));
      json(res, 200, {
        version: VERSION, port, providers,
        binding: store.binding("codex") ?? null,
        bindings: { codex: null, claude: null, ...Object.fromEntries(store.allBindings().map(b => [b.harness, b])) },
        codexPath: (await findCodex()) ?? null,
        claudePath: (await findClaude()) ?? null,
        claudeLogin: store.settings().claudeNative && await claudeLoggedIn(),
        prefs: store.allPrefs(),
        instructions: store.instructions(),
        skills: store.skills(),
        subagents: store.subagents(),
        hooks: store.hooks(),
        mcpServers: store.mcps(),
        pools: store.pools().map(p => ({ ...p, live: liveMembers(store, p) })),
        profiles: store.profiles().map(p => ({ id: p.id, name: p.name, agents: p.bindings.length, line: profileLine(p) })),
        modelEfforts: Object.fromEntries(store.catalog().map(m => [`${m.providerId}/${m.model}`, m.efforts])),
        sessions: await augmentedSessions(),
        sessionDetails: (await sessionDetails()).map(session => {
          const rows = log.filter(entry => entry.sessionId !== undefined && (entry.sessionId === session.sessionId || entry.sessionId === String(session.pid)));
          const models = [...rows.reduce((map, entry) => {
            const current = map.get(entry.model) ?? { calls: 0, errors: 0, unmetered: 0, retries: 0, subscription: 0, unpriced: 0, dropped: 0, translated: 0, passthrough: 0, providers: new Set<string>(), statuses: new Set<number>(), costUsd: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, durationMs: 0, lastAt: "" };
            current.calls += 1;
            if (entry.status >= 400) current.errors += 1;
            if ((entry.attempt ?? 1) > 1) current.retries += 1;
            if (entry.costNote === "subscription") current.subscription += 1;
            if (entry.costNote === "unpriced") current.unpriced += 1;
            if (entry.dropped?.length) current.dropped += 1;
            if (entry.route === "chat-translate") current.translated += 1;
            else current.passthrough += 1;
            const provider = entry.providerId ?? entry.model.split("/")[0];
            if (provider) current.providers.add(provider);
            current.statuses.add(entry.status);
            if (entry.inputTokens === undefined && entry.outputTokens === undefined) current.unmetered += 1;
            current.costUsd += entry.costUsd ?? 0;
            current.inputTokens += entry.inputTokens ?? 0;
            current.outputTokens += entry.outputTokens ?? 0;
            current.cachedTokens += entry.cachedTokens ?? 0;
            current.durationMs += entry.ms;
            if (entry.at > current.lastAt) current.lastAt = entry.at;
            map.set(entry.model, current);
            return map;
          }, new Map<string, { calls: number; errors: number; unmetered: number; costUsd: number; inputTokens: number; outputTokens: number; cachedTokens: number; durationMs: number; retries: number; subscription: number; unpriced: number; dropped: number; translated: number; passthrough: number; providers: Set<string>; statuses: Set<number>; lastAt: string }>()).entries()].map(([model, totals]) => ({ model, ...totals, providers: totals.providers.size, statuses: totals.statuses.size }));
          const command = resumeCommand(session.harness, session.model);
          return { ...session, recordedCostUsd: rows.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0), recordedModels: models, ...(command ? { resumeCommand: command } : {}) };
        }),
        accounts: store.accounts().map(publicAccount),
        accountSettings: store.accountSettings(),
        display: store.display(),
        settings: { ...store.settings(), webSearchKeySet: Boolean(await secrets.get(WEB_SEARCH_SECRET)) },
        clients: publicClients(),
        native: nativeFiles(),
        log: log.map(entry => ({ ...entry, ...contextFill(entry.inputTokens, store.settings().contextWindows?.[entry.model]) })),
      });
      return;
    }

    // --- profiles: every agent's settings, saved under a name -----------------
    if (path === "/api/profiles" && method === "GET") {
      json(res, 200, { profiles: store.profiles().map(p => ({ id: p.id, name: p.name, agents: p.bindings.length, line: profileLine(p), createdAt: p.createdAt })) });
      return;
    }
    if (path === "/api/profiles" && method === "POST") {
      const name = String(body.name ?? "").trim();
      if (!name) { json(res, 400, { error: "给这套设置取个名字" }); return; }
      const p = store.saveProfile(name);
      json(res, 200, { id: p.id, name: p.name });
      return;
    }
    const profileMatch = /^\/api\/profiles\/(f-[a-f0-9]+)(?:\/(apply))?$/.exec(path);
    if (profileMatch) {
      if (method === "POST" && profileMatch[2] === "apply") {
        const p = store.applyProfile(profileMatch[1] ?? "");
        if (!p) { json(res, 404, { error: "没有这套设置" }); return; }
        json(res, 200, { ok: true, name: p.name });
        return;
      }
      if (method === "DELETE" && !profileMatch[2]) { store.removeProfile(profileMatch[1] ?? ""); json(res, 200, { ok: true }); return; }
    }

    // --- model pools ---------------------------------------------------------
    if (path === "/api/pools" && method === "GET") {
      json(res, 200, { pools: store.pools().map(p => ({ ...p, live: liveMembers(store, p), efforts: poolEfforts(store, p) })) });
      return;
    }
    const poolBody = (): { name: string; strategy: "order" | "rotate" | "fastest" | "usage" | "week" | "weight" | "pace"; members: string[]; weights: Record<string, number>; pace: Record<string, number>; pattern: string; exclusive: string[]; pin?: "strict"; intent?: { judge: string; rules: Array<{ text: string; member: string }> }; clearIntent: boolean } | string => {
      const name = String(body.name ?? "").trim();
      const strategy = body.strategy === "rotate" ? "rotate" : body.strategy === "fastest" ? "fastest" : body.strategy === "usage" ? "usage" : body.strategy === "week" ? "week" : body.strategy === "weight" ? "weight" : body.strategy === "pace" ? "pace" : "order";
      const have = new Set(store.catalog().filter(m => m.providerId !== "pool").map(m => `${m.providerId}/${m.model}`));
      const nested = new Set(store.pools().map(p => `pool/${p.id}`));
      const pattern = String(body.pattern ?? "").trim();
      if (pattern && (pattern.includes("/") || pattern.split("*").length > 2)) return "通配只能有一个 *，并且不能带斜杠";
      const exclusiveRaw = Array.isArray(body.exclusive) ? body.exclusive : String(body.exclusive ?? "").split(/[\s,]+/);
      const exclusive: string[] = [];
      for (const item of exclusiveRaw) {
        const text = String(item).trim();
        if (!text) continue;
        if (text.includes("/") || text.split("*").length > 2) return "独占名单里的每一项只能有一个 *，并且不能带斜杠";
        if (!exclusive.includes(text)) exclusive.push(text);
        if (exclusive.length > 40) return "独占名单最多 40 项";
      }
      const members = [...new Set(((body.members as unknown[]) ?? []).map(String))].filter(m => have.has(m) || nested.has(m) || (m.endsWith("/*") && store.provider(m.slice(0, -2))));
      const weights: Record<string, number> = {};
      const given = body.weights;
      if (given && typeof given === "object" && !Array.isArray(given)) {
        for (const [member, value] of Object.entries(given as Record<string, unknown>)) {
          const weight = Number(value);
          if (members.includes(member) && Number.isFinite(weight) && weight > 0) weights[member] = Math.min(100, Math.round(weight));
        }
      }
      const pace: Record<string, number> = {};
      const givenPace = body.pace;
      if (givenPace && typeof givenPace === "object" && !Array.isArray(givenPace)) {
        for (const [member, value] of Object.entries(givenPace as Record<string, unknown>)) {
          const budget = Number(value);
          if (members.includes(member) && Number.isFinite(budget) && budget > 0) pace[member] = Math.min(1e12, Math.round(budget));
        }
      }
      if (!name) return "给这个池取个名字";
      if (members.length < 2) return "一个池至少要有两个来源，才谈得上切换";
      let intent: { judge: string; rules: Array<{ text: string; member: string }> } | undefined;
      const clearIntent = body.intent === null;
      if (body.intent && typeof body.intent === "object" && !Array.isArray(body.intent)) {
        const judge = String((body.intent as { judge?: unknown }).judge ?? "").trim();
        const slash = judge.indexOf("/");
        const providerId = slash > 0 ? judge.slice(0, slash) : "";
        const model = slash > 0 ? judge.slice(slash + 1) : "";
        const rawRules = (body.intent as { rules?: unknown }).rules;
        if (!providerId || !model || model.includes("/") || !store.provider(providerId)) return "意图判断模型需要是已经添加的来源/模型";
        if (!Array.isArray(rawRules) || rawRules.length === 0) return "意图规则至少要有一条";
        const rules: Array<{ text: string; member: string }> = [];
        for (const item of rawRules) {
          if (!item || typeof item !== "object") return "意图规则无效";
          const text = String((item as { text?: unknown }).text ?? "").trim();
          const member = String((item as { member?: unknown }).member ?? "").trim();
          if (!text || text.length > 80 || /[\n\r]/.test(text)) return "每条意图用 1 到 80 个字描述";
          if (!members.includes(member)) return "意图规则里的来源必须是这个池的成员";
          rules.push({ text, member });
          if (rules.length > 8) return "意图规则最多 8 条";
        }
        intent = { judge, rules };
      }
      const pin = body.pin === "strict" ? "strict" as const : undefined;
      return { name, strategy, members, weights, pace, pattern, exclusive, pin, intent, clearIntent };
    };
    if (path === "/api/pools" && method === "POST") {
      const made = poolBody();
      if (typeof made === "string") { json(res, 400, { error: made }); return; }
      const id = slugify(made.name, store.pools().map(p => p.id));
      const { clearIntent, ...fields } = made;
      const pool = { id, ...fields, members: fields.members.filter(m => m !== `pool/${id}`), pattern: fields.pattern || undefined, exclusive: fields.exclusive.length ? fields.exclusive : undefined, pace: Object.keys(fields.pace).length ? fields.pace : undefined, intent: fields.intent, createdAt: new Date().toISOString() };
      if (pool.members.length < 2) { json(res, 400, { error: "一个池至少要有两个来源，才谈得上切换" }); return; }
      store.upsertPool(pool);
      json(res, 200, pool);
      return;
    }
    const poolMatch = /^\/api\/pools\/([a-z0-9-]+)$/.exec(path);
    if (poolMatch) {
      const current = store.pool(poolMatch[1] ?? "");
      if (!current) { json(res, 404, { error: "没有这个模型池" }); return; }
      if (method === "DELETE") { store.removePool(current.id); json(res, 200, { ok: true }); return; }
      if (method === "PUT") {
        const made = poolBody();
        if (typeof made === "string") { json(res, 400, { error: made }); return; }
        const { clearIntent, ...fields } = made;
        const pool = { ...current, ...fields, members: fields.members.filter(m => m !== `pool/${current.id}`), pattern: fields.pattern || undefined, exclusive: fields.exclusive.length ? fields.exclusive : undefined, pace: Object.keys(fields.pace).length ? fields.pace : undefined, intent: clearIntent ? undefined : (fields.intent ?? current.intent) };
        if (pool.members.length < 2) { json(res, 400, { error: "一个池至少要有两个来源，才谈得上切换" }); return; }
        store.upsertPool(pool);
        json(res, 200, pool);
        return;
      }
    }

    // --- ChatGPT plan: Continue with ChatGPT --------------------------------
    if (path === "/api/plan" && method === "GET") {
      json(res, 200, {
        accounts: siwcStore.accounts().map(a => ({ id: a.id, kind: a.kind ?? "open", label: a.label, email: a.email, planUsage: a.planUsage, needsSignIn: a.needsSignIn === true })),
        signIn: planSignIn ? { status: planSignIn.status, url: planSignIn.url, ...(planSignIn.userCode ? { userCode: planSignIn.userCode } : {}), ...(planSignIn.message ? { message: planSignIn.message } : {}) } : null,
      });
      return;
    }
    if (path === "/api/plan/signin" && method === "POST") {
      planSignIn?.cancel();
      if (body.cancelOnly === true) { planSignIn = undefined; json(res, 200, { ok: true }); return; }
      try {
        const signInDeps = { storage: siwcStore, secrets, ...(deps.openUrl ? { open: deps.openUrl } : {}) };
        const label = typeof body.label === "string" && body.label.trim() ? { label: body.label } : {};
        // The default is the Codex client's device-code sign-in: one step, nothing to register. OpenAI's
        // own registered-client route stays available (mode "open") but is not offered in the console.
        const si = body.mode === "open"
          ? await beginSignIn(signInDeps, { ...label, ...(typeof body.accountId === "string" && body.accountId ? { existingId: body.accountId } : {}) })
          : body.mode === "copilot" ? await beginCopilotSignIn(signInDeps, label)
          : await beginCodexSignIn(signInDeps, label);
        const current: NonNullable<typeof planSignIn> = { status: "waiting", url: si.url, ...(si.userCode ? { userCode: si.userCode } : {}), cancel: si.cancel };
        planSignIn = current;
        si.done.then(async account => {
          try {
            await syncPlanProvider(account);
            current.status = "done";
            if (!account.planUsage) current.message = "已登录，但你没有允许使用 ChatGPT 订阅额度；重新授权时请勾选允许。";
          } catch (error) {
            current.status = "error";
            current.message = `登录成功，但读取模型失败：${String((error as Error).message)}`;
          }
        }).catch(error => {
          current.status = "error";
          current.message = String((error as Error).message);
        });
        json(res, 200, { url: si.url, ...(si.userCode ? { userCode: si.userCode } : {}) });
      } catch (error) {
        json(res, 409, { error: String((error as Error).message) });
      }
      return;
    }
    const planMatch = /^\/api\/plan\/([a-z0-9-]+)(?:\/(models))?$/.exec(path);
    if (planMatch) {
      const account = siwcStore.accounts().find(a => a.id === planMatch[1]);
      if (!account) { json(res, 404, { error: "没有这个账号" }); return; }
      if (planMatch[2] === "models" && method === "POST") {
        try {
          const provider = await syncPlanProvider(account);
          json(res, 200, { models: provider.models });
        } catch (error) {
          json(res, 409, { error: String((error as Error).message) });
        }
        return;
      }
      if (method === "DELETE" && !planMatch[2]) {
        const { revoked } = await signOut({ storage: siwcStore, secrets }, account.id);
        for (const p of store.providers().filter(x => x.plan?.accountId === account.id)) store.removeProvider(p.id);
        json(res, 200, { ok: true, revoked });
        return;
      }
    }

    // --- tasks: hand work to an agent, watch it, read what came back ---------
    if (path === "/api/tasks" && method === "GET") {
      json(res, 200, { tasks: tasks.list(), running: tasks.running() });
      return;
    }
    if (path === "/api/tasks" && method === "DELETE") {
      json(res, 200, { cleared: tasks.clearFinished() });
      return;
    }
    if (path === "/api/tasks" && method === "POST") {
      const agent = String(body.agent ?? "");
      const text = String(body.task ?? "").trim();
      if (!agent || !text) { json(res, 400, { error: "需要选一个 agent，并写清楚任务" }); return; }
      if (!LAUNCHERS[agent]?.headless) { json(res, 409, { error: "这个 agent 还没有无界面的调用方式" }); return; }
      try {
        const { task } = await startTask(agent, {
          task: text, from: "console", depth: 1,
          ...(typeof body.model === "string" && body.model ? { model: body.model } : {}),
          ...(typeof body.effort === "string" && body.effort ? { effort: body.effort } : {}),
          ...(typeof body.cwd === "string" && body.cwd.startsWith("/") ? { cwd: body.cwd } : {}),
        });
        json(res, 202, { task });
      } catch (error) {
        json(res, 409, { error: String((error as Error).message ?? error) });
      }
      return;
    }
    const taskStop = /^\/api\/tasks\/(t-[a-z0-9]+)\/stop$/.exec(path);
    if (taskStop && method === "POST") {
      json(res, tasks.stop(taskStop[1] ?? "") ? 200 : 404, { ok: tasks.get(taskStop[1] ?? "")?.status === "running" });
      return;
    }

    // --- ChatGPT desktop app: start it on this gateway, or plainly ------------
    if (path === "/api/chatgpt" && method === "GET") {
      json(res, 200, { ...(await chatgptStatus(port)), gateway: gatewayBase(port) });
      return;
    }
    if ((path === "/api/chatgpt/enhance" || path === "/api/chatgpt/native") && method === "POST") {
      const status = await chatgptStatus(port);
      if (!status.installed) {
        json(res, 404, { error: "没有找到 ChatGPT 桌面端" });
        return;
      }
      // Restarting closes the user's running app, so it only happens when the console asked for it explicitly.
      if (status.running && body.restart !== true) {
        json(res, 409, { error: "ChatGPT 正在运行，需要重启才能切换", needsRestart: true });
        return;
      }
      let launcher: string | undefined;
      if (path === "/api/chatgpt/enhance") {
        if (!store.providers().length) {
          json(res, 409, { error: "还没有模型来源，先添加一个再增强" });
          return;
        }
        launcher = (await prepareLauncher(store.dir, port, store.providers()))?.launcher;
        if (!launcher) {
          json(res, 500, { error: "生成启动器失败：找不到 ChatGPT 自带的 Codex 程序" });
          return;
        }
      }
      const result = await restartChatgpt(launcher);
      json(res, result.ok ? 200 : 500, result.ok ? { ok: true, enhanced: Boolean(launcher), staticCatalog: status.staticCatalog } : { error: result.error });
      return;
    }

    if (path === "/api/settings") {
      if (method === "GET") { json(res, 200, store.settings()); return; }
      if (method === "PUT") {
        const patch: { agentCalls?: boolean; claudeNative?: boolean; mask?: Array<{ id: string; find: string; block?: boolean; redact?: boolean }>; think?: "keep" | "strip" | "show"; paramRules?: ParamRule[]; otlpUrl?: string; contextWindows?: Record<string, number>; keepAwake?: boolean; webSearch?: boolean; imageGen?: boolean; imageModel?: string; visionModel?: string; blindModels?: string[]; spendAlertUsd?: number } = {};
        if (typeof body.agentCalls === "boolean") patch.agentCalls = body.agentCalls;
        if (typeof body.claudeNative === "boolean") patch.claudeNative = body.claudeNative;
        if (typeof body.keepAwake === "boolean") patch.keepAwake = body.keepAwake;
        if (typeof body.webSearch === "boolean") patch.webSearch = body.webSearch;
        if (body.spendAlertUsd !== undefined) {
          if (body.spendAlertUsd === "" || body.spendAlertUsd === null || body.spendAlertUsd === 0) patch.spendAlertUsd = undefined;
          else {
            const value = Number(body.spendAlertUsd);
            if (!Number.isFinite(value) || value < 0 || value > 1_000_000) { json(res, 400, { error: "估算提醒需要是 0 到 1000000 之间的美元数" }); return; }
            patch.spendAlertUsd = Math.round(value * 100) / 100;
          }
        }
        if (typeof body.imageGen === "boolean") patch.imageGen = body.imageGen;
        if (body.imageModel !== undefined) {
          const imageModel = String(body.imageModel ?? "").trim();
          if (imageModel && !/^[A-Za-z0-9._-]{1,40}\/[A-Za-z0-9._:-]{1,80}$/.test(imageModel)) { json(res, 400, { error: "生图模型要写成 来源/模型" }); return; }
          if (imageModel && !store.provider(imageModel.slice(0, imageModel.indexOf("/")))) { json(res, 400, { error: "没有这个来源" }); return; }
          patch.imageModel = imageModel;
        }
        const modelId = /^[A-Za-z0-9._-]{1,40}\/[A-Za-z0-9._:-]{1,80}$/;
        if (body.visionModel !== undefined) {
          const visionModel = String(body.visionModel ?? "").trim();
          if (visionModel && !modelId.test(visionModel)) { json(res, 400, { error: "看图模型要写成 来源/模型" }); return; }
          if (visionModel && !store.provider(visionModel.slice(0, visionModel.indexOf("/")))) { json(res, 400, { error: "没有这个来源" }); return; }
          patch.visionModel = visionModel;
        }
        if (body.blindModels !== undefined) {
          if (!Array.isArray(body.blindModels)) { json(res, 400, { error: "看不见图的模型需要是列表" }); return; }
          const blindModels: string[] = [];
          for (const item of body.blindModels) {
            const name = String(item ?? "").trim();
            if (!name) continue;
            if (!modelId.test(name)) { json(res, 400, { error: "看不见图的模型要写成 来源/模型" }); return; }
            if (!store.provider(name.slice(0, name.indexOf("/")))) { json(res, 400, { error: "没有这个来源" }); return; }
            if (!blindModels.includes(name)) blindModels.push(name);
            if (blindModels.length > 40) { json(res, 400, { error: "最多 40 个看不见图的模型" }); return; }
          }
          patch.blindModels = blindModels;
        }
        if (body.think === "keep" || body.think === "strip" || body.think === "show") patch.think = body.think;
        if (body.mask !== undefined) {
          if (!Array.isArray(body.mask)) { json(res, 400, { error: "脱敏规则需要是列表" }); return; }
          const mask: Array<{ id: string; find: string; block?: boolean; redact?: boolean }> = [];
          for (const item of body.mask) {
            if (!item || typeof item !== "object") { json(res, 400, { error: "脱敏规则无效" }); return; }
            const find = String((item as { find?: unknown }).find ?? "").trim();
            const id = String((item as { id?: unknown }).id ?? mask.length + 1).slice(0, 40);
            if (find.length < 4 || find.length > 200 || find.includes("[[es-")) { json(res, 400, { error: "每一条至少 4 个字符，最多 200，并且不能包含 [[es-" }); return; }
            const block = (item as { block?: unknown }).block === true;
            const redact = !block && (item as { redact?: unknown }).redact === true;
            mask.push({ id, find, ...(block ? { block: true } : {}), ...(redact ? { redact: true } : {}) });
            if (mask.length > 30) { json(res, 400, { error: "最多 30 条脱敏规则" }); return; }
          }
          patch.mask = mask;
        }
        if (body.paramRules !== undefined) {
          if (!Array.isArray(body.paramRules)) { json(res, 400, { error: "参数规则需要是列表" }); return; }
          const paramRules: ParamRule[] = [];
          for (const item of body.paramRules) {
            const normalized = normalizeParamRule(item);
            if ("error" in normalized) { json(res, 400, { error: normalized.error }); return; }
            paramRules.push(normalized.rule);
            if (paramRules.length > 20) { json(res, 400, { error: "最多 20 条参数规则" }); return; }
          }
          patch.paramRules = paramRules;
        }
        if (body.otlpUrl !== undefined) {
          const url = String(body.otlpUrl ?? "").trim();
          if (url && !otlpUrlAllowed(url)) { json(res, 400, { error: "导出地址需要是不带账号的 http 或 https" }); return; }
          patch.otlpUrl = url;
        }
        if (body.contextWindows !== undefined) {
          const normalized = normalizeContextWindows(body.contextWindows);
          if ("error" in normalized) { json(res, 400, { error: normalized.error }); return; }
          patch.contextWindows = normalized.windows;
        }
        const searchKey = typeof body.webSearchKey === "string" ? body.webSearchKey.trim() : "";
        if (body.clearWebSearchKey === true && searchKey) { json(res, 400, { error: "不能同时保存和清除搜索 Key" }); return; }
        if (searchKey && !webSearchKeyAllowed(searchKey)) { json(res, 400, { error: "搜索 Key 需要 8 到 200 位，只能包含字母、数字、点、下划线和连字符" }); return; }
        if (searchKey) await secrets.set(WEB_SEARCH_SECRET, searchKey);
        if (body.clearWebSearchKey === true) await secrets.delete(WEB_SEARCH_SECRET);
        const saved = store.setSettings(patch);
        syncWake(saved.keepAwake === true);
        json(res, 200, saved);
        return;
      }
    }

    if (path === "/api/clients" && method === "POST") {
      const name = String(body.name ?? "").trim();
      if (!name || name.length > 40 || name.includes("\n")) { json(res, 400, { error: "客户端需要名称" }); return; }
      const list = store.clients();
      if (list.length >= 20) { json(res, 400, { error: "最多 20 个客户端" }); return; }
      if (list.some(item => item.name === name)) { json(res, 400, { error: "客户端名称重复" }); return; }
      let invalid = "";
      const limit = (key: string, max: number, label: string) => {
        const value = (body as Record<string, unknown>)[key];
        if (value === undefined || value === null || value === "") return undefined;
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0 || n > max) { invalid = label; return undefined; }
        return n;
      };
      const dailyTokens = limit("dailyTokens", 1e12, "每天 token 额度无效");
      const dailyUsd = limit("dailyUsd", 1_000_000, "每天花费额度无效");
      const weeklyTokens = limit("weeklyTokens", 1e12, "每周 token 额度无效");
      const weeklyUsd = limit("weeklyUsd", 1_000_000, "每周花费额度无效");
      const monthlyTokens = limit("monthlyTokens", 1e12, "每月 token 额度无效");
      const monthlyUsd = limit("monthlyUsd", 1_000_000, "每月花费额度无效");
      if (invalid) { json(res, 400, { error: invalid }); return; }
      const token = clientToken();
      const client: ClientAccess = {
        id: clientId(), name, tokenHash: clientHash(token), createdAt: new Date().toISOString(),
        ...(dailyTokens !== undefined ? { dailyTokens } : {}), ...(dailyUsd !== undefined ? { dailyUsd } : {}),
        ...(weeklyTokens !== undefined ? { weeklyTokens } : {}), ...(weeklyUsd !== undefined ? { weeklyUsd } : {}),
        ...(monthlyTokens !== undefined ? { monthlyTokens } : {}), ...(monthlyUsd !== undefined ? { monthlyUsd } : {}),
      };
      store.saveClients([...list, client]);
      json(res, 200, { id: client.id, name, token });
      return;
    }
    const clientDelete = /^\/api\/clients\/(c[a-f0-9]+)$/.exec(path);
    if (clientDelete && method === "DELETE") {
      store.saveClients(store.clients().filter(item => item.id !== clientDelete[1]));
      json(res, 200, { ok: true });
      return;
    }
    if (path === "/api/backup" && method === "POST") {
      const passphrase = String(body.passphrase ?? "");
      try {
        json(res, 200, encryptBackup(JSON.stringify(store.snapshot()), passphrase));
      } catch (error) {
        json(res, 400, { error: String((error as Error).message ?? error) });
      }
      return;
    }
    if (path === "/api/backup/restore" && method === "POST") {
      const passphrase = String(body.passphrase ?? "");
      const backup = body.backup as BackupFile;
      try {
        const parsed = JSON.parse(decryptBackup(backup, passphrase)) as { version?: number; providers?: unknown; bindings?: unknown };
        if (parsed.version !== 1 || !Array.isArray(parsed.providers) || !Array.isArray(parsed.bindings)) {
          json(res, 400, { error: "这份备份不是 EasySwitch 的状态" });
          return;
        }
        const preview = previewBackup(store.snapshot() as unknown as Record<string, unknown>, parsed as unknown as Record<string, unknown>);
        if (body.preview === true) { json(res, 200, { preview }); return; }
        store.restoreSnapshot(parsed as never);
        json(res, 200, { ok: true, preview });
      } catch (error) {
        json(res, 400, { error: "口令不对，或备份已损坏" });
      }
      return;
    }

    // --- billing: display currency, per-provider billing mode and prices ----
    if (path === "/api/display") {
      if (method === "GET") { json(res, 200, store.display()); return; }
      if (method === "PUT") {
        const patch: Partial<DisplaySettings> = {};
        if (body.currency === "USD" || body.currency === "CNY") patch.currency = body.currency;
        if (typeof body.usdToCny === "number" && body.usdToCny > 0 && body.usdToCny < 1000) patch.usdToCny = body.usdToCny;
        json(res, 200, store.setDisplay(patch));
        return;
      }
    }
    const billingMatch = /^\/api\/providers\/([a-z0-9-]+)\/(billing|prices)$/.exec(path);
    if (billingMatch && method === "PUT") {
      const provider = store.provider(billingMatch[1] ?? "");
      if (!provider) { json(res, 404, { error: "没有这个模型来源" }); return; }
      if (billingMatch[2] === "billing") {
        if (body.billing !== "usage" && body.billing !== "subscription") { json(res, 400, { error: "billing 需要是 usage 或 subscription" }); return; }
        provider.billing = body.billing;
      } else {
        const model = String(body.model ?? "").trim();
        if (!model) { json(res, 400, { error: "需要模型名" }); return; }
        const prices = { ...(provider.prices ?? {}) };
        const r = body.rates as Record<string, unknown> | null | undefined;
        if (r === null) delete prices[model];
        else {
          const num = (v: unknown) => (typeof v === "number" && v >= 0 && v <= 1_000_000 ? v : 0);
          prices[model] = { input: num(r?.input), output: num(r?.output), cacheRead: num(r?.cacheRead), cacheWrite: num(r?.cacheWrite) };
        }
        if (Object.keys(prices).length) provider.prices = prices; else delete provider.prices;
      }
      store.upsertProvider(provider);
      json(res, 200, publicProvider(provider, Boolean(await secrets.get(provider.id))));
      return;
    }
    const modelsDevMatch = /^\/api\/providers\/([a-z0-9-]+)\/models-dev$/.exec(path);
    if (modelsDevMatch && method === "POST") {
      const provider = store.provider(modelsDevMatch[1] ?? "");
      if (!provider) { json(res, 404, { error: "没有这个模型来源" }); return; }
      const dev = String(body.dev ?? provider.id).trim();
      if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(dev)) { json(res, 400, { error: "models.dev 的名称无效" }); return; }
      let catalog = body.catalog;
      if (catalog === undefined) {
        try {
          const response = await fetch("https://models.dev/api.json", { signal: AbortSignal.timeout(8000) });
          if (!response.ok) { json(res, 400, { error: "公开目录暂时读不到" }); return; }
          catalog = await response.json();
        } catch {
          json(res, 400, { error: "公开目录暂时读不到" });
          return;
        }
      }
      const result = modelsDevSupplements(catalog, dev, provider.id, provider.models, provider.prices ?? {}, store.settings().contextWindows ?? {});
      if ("error" in result) { json(res, 400, { error: result.error }); return; }
      if (Object.keys(result.prices).length) provider.prices = { ...(provider.prices ?? {}), ...result.prices };
      store.upsertProvider(provider);
      if (Object.keys(result.windows).length) store.setSettings({ contextWindows: { ...(store.settings().contextWindows ?? {}), ...result.windows } });
      json(res, 200, { filled: result.filled });
      return;
    }

    // --- every agent we know of, with what is installed on this Mac ---------
    if (path === "/api/agents" && method === "GET") {
      if (!agentCache || Date.now() - agentCache.at > 30_000) agentCache = { at: Date.now(), list: await detectAgents() };
      await Promise.all(agentCache.list.filter(a => a.installed && LAUNCHERS[a.id]).map(a => levelsOf(a.id)));
      json(res, 200, { agents: agentCache.list.map(a => ({ ...a, can: hasLauncher(a.id) ?? null })) });
      return;
    }
    const agentAction = /^\/api\/agents\/([a-z0-9-]+)\/(launch|command)$/.exec(path);
    if (agentAction && method === "POST") {
      const id = agentAction[1] ?? "";
      const q = new URL(req.url ?? "", "http://x").searchParams;
      const made = await interactiveSpec(id, {
        ...(typeof body.model === "string" && body.model ? { model: body.model } : q.get("model") ? { model: q.get("model")! } : {}),
        ...(typeof body.effort === "string" && body.effort ? { effort: body.effort } : q.get("effort") ? { effort: q.get("effort")! } : {}),
      });
      if ("error" in made) { json(res, made.status, { error: made.error }); return; }
      if (agentAction[2] === "command") {
        // For the `es` command: the caller runs this in its own terminal and removes sessionDir afterwards.
        json(res, 200, { command: made.spec.command, args: made.spec.args, env: made.spec.env, unset: made.spec.unset ?? [], sessionDir: made.sessionDir, model: made.model, name: made.name });
        return;
      }
      const launcher = LAUNCHERS[id]!;
      await launchInTerminal(commandLine(made.spec), `${made.name} · ${made.model}（只在这个窗口生效，关掉窗口即回到原样${launcher.verified ? "" : "；这个启动方式还没在真实程序上实测"}）`);
      json(res, 200, { ok: true, model: made.model, verified: launcher.verified });
      return;
    }
    const agentOpen = /^\/api\/agents\/([a-z0-9-]+)\/open$/.exec(path);
    if (agentOpen && method === "POST") {
      const found = (agentCache?.list ?? await detectAgents()).find(a => a.id === agentOpen[1]);
      if (!found?.installed || !found.where) {
        json(res, 404, { error: "没有检测到这个 agent" });
        return;
      }
      // An app bundle opens as itself; a command opens in a Terminal window. Nothing is configured.
      if (found.where.endsWith(".app")) await runOpen(found.where);
      else await launchInTerminal(`'${found.where.replace(/'/g, `'\\''`)}'`, `${found.name}（EasySwitch 只负责打开，没有改动它的任何配置）`);
      json(res, 200, { ok: true });
      return;
    }

    // --- subscription accounts: isolated homes, manual or automatic choice --
    if (path === "/api/accounts" && method === "GET") {
      json(res, 200, { accounts: store.accounts().map(publicAccount), settings: store.accountSettings() });
      return;
    }
    if (path === "/api/accounts/settings" && method === "PUT") {
      const settings = store.setAccountSettings({
        ...(typeof body.autoPick === "boolean" ? { autoPick: body.autoPick } : {}),
        ...(typeof body.defaultRestHours === "number" && body.defaultRestHours > 0 ? { defaultRestHours: Math.min(body.defaultRestHours, 168) } : {}),
      });
      json(res, 200, settings);
      return;
    }
    if (path === "/api/accounts" && method === "POST") {
      const harness = body.harness === "claude" ? "claude" : body.harness === "codex" ? "codex" : undefined;
      if (!harness) {
        json(res, 400, { error: "harness 需要是 codex 或 claude" });
        return;
      }
      json(res, 201, publicAccount(createAccount(store, harness, String(body.label ?? ""))));
      return;
    }
    if (path === "/api/accounts/launch" && method === "POST") {
      const harness = body.harness === "claude" ? "claude" : "codex";
      const label = harness === "codex" ? "ChatGPT" : "Claude Code";
      let account = typeof body.accountId === "string" ? store.account(body.accountId) : undefined;
      let note: string | undefined;
      if (!account) {
        const picked = pickAccount(store, harness);
        if (!picked.ok) {
          json(res, 409, { error: picked.reason });
          return;
        }
        account = picked.account;
        note = picked.note;
      }
      const binary = harness === "codex" ? await findCodex() : await findClaude();
      if (!binary) {
        json(res, 409, { error: `找不到 ${label} 的命令` });
        return;
      }
      const command = accountCommandLine(binary, account);
      await launchInTerminal(command, `${label} · 账号「${account.label}」（独立的登录目录；第一次用需要在这里登录一次；关掉窗口即结束）`);
      touchAccount(store, account.id);
      json(res, 200, { account: publicAccount(account), ...(note ? { note } : {}) });
      return;
    }
    const accountMatch = /^\/api\/accounts\/(a-[a-z0-9]+)$/.exec(path);
    if (accountMatch) {
      const account = store.account(accountMatch[1] ?? "");
      if (!account) {
        json(res, 404, { error: "没有这个账号" });
        return;
      }
      if (method === "PATCH") {
        if (body.proxy !== undefined) {
          const proxyText = String(body.proxy ?? "").trim();
          if (proxyText && !normalizeProxy(proxyText)) { json(res, 400, { error: "代理需要是不带账号密码的 http:// 地址" }); return; }
        }
        if (typeof body.label === "string" && body.label.trim()) account.label = body.label.trim();
        if (typeof body.enabled === "boolean") account.enabled = body.enabled;
        if (body.proxy !== undefined) {
          const proxy = normalizeProxy(String(body.proxy ?? ""));
          if (proxy) account.proxy = proxy;
          else delete account.proxy;
        }
        store.upsertAccount(account);
        if (body.rest === true) markResting(store, account.id, typeof body.restHours === "number" ? new Date(Date.now() + body.restHours * 3_600_000) : undefined);
        if (body.rest === false) clearResting(store, account.id);
        json(res, 200, publicAccount(store.account(account.id)!));
        return;
      }
      if (method === "DELETE") {
        // Only the record goes; the directory (login and history) stays on disk so nothing is lost by accident.
        store.removeAccount(account.id);
        json(res, 200, { ok: true, keptDirectory: account.home });
        return;
      }
    }

    // --- one-paste onboarding: parse whatever the vendor handed over, add,
    // probe, and attach to any harness that is still on native -------------
    if (method === "POST" && path === "/api/import") {
      const text = String(body.text ?? "");
      const parsed = parsePaste(text);
      if (!parsed.baseUrl) {
        json(res, 422, { error: parsed.found.length
          ? `只认出了${parsed.found.join("和")}，还不够添加来源`
          : "没有认出地址或 Key；把中转站给你的使用说明整段粘贴进来", ...(parsed.keyUrl ? { keyUrl: parsed.keyUrl } : {}) });
        return;
      }
      const name = String(body.name ?? "").trim() || nameFromUrl(parsed.baseUrl);
      let provider: Provider;
      try {
        provider = await addAndProbe({ name, baseUrl: parsed.baseUrl.replace(/\/+$/, ""), apiKey: parsed.apiKey ?? "" });
      } catch (error) {
        json(res, 502, { error: String((error as Error).message ?? error) });
        return;
      }
      const attached = attachFreeHarnesses(provider.id);
      json(res, 201, { provider: publicProvider(provider, Boolean(parsed.apiKey)), attached, summary: importSummary(provider, parsed) });
      return;
    }

    // --- import from an existing opencodex config --------------------------
    if (path === "/api/import/opencodex") {
      const configPath = typeof body.configPath === "string" && body.configPath.trim() ? body.configPath.trim() : undefined;
      if (method === "GET") {
        json(res, 200, { candidates: opencodexCandidates(configPath).map(c => ({ ...c, icon: iconForBaseUrl(c.baseUrl, c.name) })) });
        return;
      }
      if (method === "POST") {
        const chosen = Array.isArray(body.chosen) ? body.chosen.filter((c: unknown) => typeof c === "string") : [];
        if (!chosen.length) {
          json(res, 400, { error: "没有选择要导入的来源" });
          return;
        }
        const result = await importFromOpencodex(chosen, configPath, store, secrets, async (provider, apiKey) => {
          const { models } = await listModels(provider, apiKey);
          return { models };
        });
        json(res, 200, result);
        return;
      }
    }

    // Read Claude Code, Codex, and CC Switch. Nothing is written back.
    // Nothing is saved until the user checks a row.
    if (path === "/api/import/local") {
      const source = readLocalSource();
      if (method === "GET") {
        json(res, 200, { candidates: localCandidates(source).map(c => ({ ...c, icon: c.baseUrl ? iconForBaseUrl(c.baseUrl, c.name) : "newapi-color" })) });
        return;
      }
      if (method === "POST") {
        const chosen = Array.isArray(body.chosen) ? body.chosen.filter((c: unknown) => typeof c === "string") : [];
        if (!chosen.length) { json(res, 400, { error: "没有选择要导入的来源" }); return; }
        const result = await importLocal(chosen, source, store, secrets, async (provider, apiKey) => {
          const { models } = await listModels(provider, apiKey);
          return { models };
        });
        json(res, 200, result);
        return;
      }
    }

    if (method === "POST" && path === "/api/providers") {
      const name = String(body.name ?? "").trim();
      const baseUrl = String(body.baseUrl ?? "").trim().replace(/\/+$/, "");
      const apiKey = String(body.apiKey ?? "").trim();
      const anthropicBaseUrl = String(body.anthropicBaseUrl ?? "").trim().replace(/\/+$/, "");
      const proxyText = String(body.proxy ?? "").trim();
      const proxy = normalizeProxy(proxyText);
      if (proxyText && !proxy) { json(res, 400, { error: "代理需要是不带账号密码的 http:// 地址" }); return; }
      if (!name || !/^https?:\/\//.test(baseUrl) || (anthropicBaseUrl && !/^https?:\/\//.test(anthropicBaseUrl))) {
        json(res, 400, { error: "需要名称和以 http(s):// 开头的地址" });
        return;
      }
      // Wire differences (auth header, extra headers, paths) come from the preset, never from the page.
      const preset = PRESETS.find(x => x.id === body.presetId);
      const urlParams: Record<string, string> = {};
      for (const { key } of preset?.urlParams ?? []) {
        const value = String((body.urlParams as Record<string, unknown> | undefined)?.[key] ?? "").trim();
        if (value) urlParams[key] = value;
      }
      const provider: Provider = {
        id: slugify(name, [...store.providers().map(p => p.id), "pool"]),
        name, baseUrl, models: preset?.models ? [...preset.models] : [], route: "chat-translate", routePinned: false, streamUsage: true,
        // The free tier has no key: its JWT is bootstrapped per call (see mimo-free.ts).
        ...(isMimoFree({ baseUrl }) ? { mimoFree: true } : {}),
        ...(anthropicBaseUrl ? { anthropicBaseUrl } : {}),
        ...(Object.keys(urlParams).length ? { urlParams } : {}),
        ...(preset?.wire ? { wire: preset.wire } : {}),
        ...(preset && preset.id !== "relay" ? { icon: preset.icon } : {}),
        // Coding plans are flat monthly subscriptions: per-call cost would be fiction.
        ...(preset?.category === "编程套餐" ? { billing: "subscription" as const } : {}),
        ...(proxy ? { proxy } : {}),
        createdAt: new Date().toISOString(),
      };
      try {
        expandUrl(provider.baseUrl, provider.urlParams);
      } catch (error) {
        if (error instanceof UnresolvedPlaceholder) {
          json(res, 400, { error: error.message });
          return;
        }
        throw error;
      }
      if (apiKey) await secrets.set(provider.id, apiKey);
      const { models } = await listModels(provider, apiKey || undefined);
      provider.models = models;
      store.upsertProvider(provider);
      json(res, 201, publicProvider(provider, Boolean(apiKey)));
      return;
    }

    const proxyMatch = /^\/api\/providers\/([a-z0-9-]+)\/proxy$/.exec(path);
    if (proxyMatch && method === "PUT") {
      const provider = store.provider(proxyMatch[1] ?? "");
      if (!provider) { json(res, 404, { error: "没有这个模型来源" }); return; }
      const proxyText = String(body.proxy ?? "").trim();
      const proxy = normalizeProxy(proxyText);
      if (proxyText && !proxy) { json(res, 400, { error: "代理需要是不带账号密码的 http:// 地址" }); return; }
      if (proxy) provider.proxy = proxy; else delete provider.proxy;
      store.upsertProvider(provider);
      json(res, 200, publicProvider(provider, true));
      return;
    }

    // --- key pool ---------------------------------------------------------
    const keyMatch = /^\/api\/providers\/([a-z0-9-]+)\/keys(?:\/([a-z0-9-]+))?$/.exec(path);
    if (keyMatch) {
      const provider = store.provider(keyMatch[1] ?? "");
      if (!provider) {
        json(res, 404, { error: "没有这个模型来源" });
        return;
      }
      const keyId = keyMatch[2];
      if (method === "POST" && !keyId) {
        const label = String(body.label ?? "").trim();
        const apiKey = String(body.apiKey ?? "").trim();
        if (!apiKey) {
          json(res, 400, { error: "Key 不能为空" });
          return;
        }
        const key: { id: string; label: string; enabled: boolean; addedAt: string; proxy?: string } = { id: newKeyId(), label: label || `Key ${(provider.keys?.length ?? 0) + 1}`, enabled: true, addedAt: new Date().toISOString() };
        const keyProxyText = String(body.proxy ?? "").trim();
        const keyProxy = normalizeProxy(keyProxyText);
        if (keyProxyText && !keyProxy) { json(res, 400, { error: "代理需要是不带账号密码的 http:// 地址" }); return; }
        if (keyProxy) key.proxy = keyProxy;
        await secrets.set(keySecretId(provider.id, key.id), apiKey);
        provider.keys = [...(provider.keys ?? []), key];
        store.upsertProvider(provider);
        json(res, 201, publicProvider(provider, true));
        return;
      }
      if (keyId) {
        const key = provider.keys?.find(k => k.id === keyId);
        if (!key) {
          json(res, 404, { error: "没有这把 Key" });
          return;
        }
        if (method === "PATCH") {
          if (typeof body.label === "string" && body.label.trim()) key.label = body.label.trim();
          if (typeof body.enabled === "boolean") key.enabled = body.enabled;
          store.upsertProvider(provider);
        } else if (method === "DELETE") {
          provider.keys = provider.keys?.filter(k => k.id !== keyId);
          await secrets.delete(keySecretId(provider.id, key.id));
          store.upsertProvider(provider);
        } else {
          json(res, 405, { error: "不支持的操作" });
          return;
        }
        json(res, 200, publicProvider(provider, true));
        return;
      }
    }

    const levelsMatch = /^\/api\/providers\/([a-z0-9-]+)\/model-efforts$/.exec(path);
    if (levelsMatch && method === "PUT") {
      // The user's word on which thinking levels a model has (a relay that takes more than EasySwitch knows).
      const provider = store.provider(levelsMatch[1] ?? "");
      const model = String(body.model ?? "");
      if (!provider || !model) { json(res, 404, { error: "没有这个来源或模型" }); return; }
      const levels = Array.isArray(body.levels) ? (body.levels as unknown[]).map(String).filter(l => /^[a-z][a-z0-9-]*$/.test(l)) : [];
      const modelEffortsSet = { ...(provider.modelEfforts ?? {}) };
      if (Array.isArray(body.levels)) modelEffortsSet[model] = levels; else delete modelEffortsSet[model];
      if (Object.keys(modelEffortsSet).length) provider.modelEfforts = modelEffortsSet; else delete provider.modelEfforts;
      store.upsertProvider(provider);
      json(res, 200, { model, levels: modelEfforts(provider, model) });
      return;
    }
    const providerMatch = /^\/api\/providers\/([a-z0-9-]+)(?:\/(probe|route))?$/.exec(path);
    if (providerMatch) {
      const provider = store.provider(providerMatch[1] ?? "");
      if (!provider) {
        json(res, 404, { error: "没有这个模型来源" });
        return;
      }
      const action = providerMatch[2];
      if (method === "DELETE" && !action) {
        for (const key of provider.keys ?? []) await secrets.delete(keySecretId(provider.id, key.id));
        store.removeProvider(provider.id);
        await secrets.delete(provider.id);
        json(res, 200, { ok: true });
        return;
      }
      if (method === "POST" && action === "probe") {
        const model = String(body.model ?? provider.defaultModel ?? provider.models[0] ?? "");
        if (!model) {
          json(res, 400, { error: "先选一个模型再测试" });
          return;
        }
        const apiKey = await secrets.get(provider.id);
        const { report, models, streamUsage } = await probeProvider(provider, apiKey, model);
        if (models.length) provider.models = models;
        provider.defaultModel = model;
        provider.probe = report;
        provider.streamUsage = streamUsage;
        if (!provider.routePinned) provider.route = report.recommendedRoute;
        if (report.recommendedMessagesRoute) provider.messagesRoute = report.recommendedMessagesRoute;
        store.upsertProvider(provider);
        json(res, 200, publicProvider(provider, Boolean(apiKey)));
        return;
      }
      if (method === "POST" && action === "route") {
        const route = body.route as ProviderRoute | null;
        if (route === null) {
          provider.routePinned = false;
          provider.route = provider.probe?.recommendedRoute ?? provider.route;
        } else if (route === "responses-native" || route === "chat-translate") {
          provider.routePinned = true;
          provider.route = route;
        } else {
          json(res, 400, { error: "未知的线路" });
          return;
        }
        store.upsertProvider(provider);
        json(res, 200, publicProvider(provider, Boolean(await secrets.get(provider.id))));
        return;
      }
    }

    if (method === "GET" && path === "/api/presets") {
      json(res, 200, PRESETS);
      return;
    }

    if (method === "GET" && (path === "/api/usage" || path === "/api/usage/calls")) {
      const range = (new URL(req.url ?? "", "http://x").searchParams.get("range") ?? "7d") as UsageRange;
      if (!["today", "7d", "30d", "all"].includes(range)) {
        json(res, 400, { error: "未知的时间范围" });
        return;
      }
      const since = rangeStart(range);
      const entries = ledger ? ledger.read(since) : [...log].reverse().filter(e => !since || new Date(e.at) >= since);
      if (path === "/api/usage/calls") { json(res, 200, { calls: recordedCalls(entries) }); return; }
      const summary = summarize(entries, range);
      const today = summary.days.at(-1)?.costUsd ?? 0;
      const alert = spendAlert(today, store.settings().spendAlertUsd);
      json(res, 200, { ...summary, ...(alert ? { spendAlert: alert } : {}) });
      return;
    }

    const stopMatch = /^\/api\/sessions\/(\d+)\/stop$/.exec(path);
    if (method === "POST" && stopMatch) {
      const pid = Number(stopMatch[1]);
      // Only ever signal a process that carries an EasySwitch session marker.
      if (!(await augmentedSessions()).includes(pid)) {
        json(res, 404, { error: "不是 EasySwitch 启动的会话" });
        return;
      }
      process.kill(pid, "SIGTERM");
      json(res, 200, { ok: true });
      return;
    }

    const bindingMatch = /^\/api\/bindings\/([a-z0-9-]+)$/.exec(path);
    if (bindingMatch && !AGENTS.some(a => a.id === bindingMatch[1])) {
      json(res, 404, { error: "不认识这个 agent" });
      return;
    }
    if (method === "DELETE" && bindingMatch) {
      // Back to native for this harness: no augmented model at all.
      store.clearBinding(bindingMatch[1] as Harness);
      json(res, 200, { ok: true });
      return;
    }
    if (method === "PUT" && bindingMatch) {
      const harness = bindingMatch[1] as Harness;
      const model = String(body.model ?? "");
      // A pool is a model like any other as far as an agent is concerned.
      const provider = body.providerId === "pool" && store.pool(model) ? { id: "pool" } : store.provider(String(body.providerId ?? ""));
      if (!provider || !model) {
        json(res, 400, { error: "需要选择模型来源和模型" });
        return;
      }
      store.setBinding({ harness, providerId: provider.id, model });
      json(res, 200, store.binding(harness));
      return;
    }
    // Thinking level and the other models an agent runs belong to the agent, whatever its main model is (even native).
    if (path === "/api/instructions" && method === "PUT") {
      if (!Array.isArray(body.instructions)) { json(res, 400, { error: "指令需要是列表" }); return; }
      const instructions: Instruction[] = [];
      for (const item of body.instructions) {
        if (!item || typeof item !== "object") { json(res, 400, { error: "指令无效" }); return; }
        const name = String((item as { name?: unknown }).name ?? "").trim();
        const text = String((item as { text?: unknown }).text ?? "").trim();
        const id = String((item as { id?: unknown }).id ?? "i" + (instructions.length + 1)).replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "i" + (instructions.length + 1);
        if (!name || text.length < 1 || text.length > 8000 || name.length > 40) { json(res, 400, { error: "指令需要名称，正文最多 8000 字" }); return; }
        if (instructions.some(saved => saved.id === id)) { json(res, 400, { error: "指令编号重复" }); return; }
        instructions.push({ id, name, text });
        if (instructions.length > 20) { json(res, 400, { error: "最多 20 条指令" }); return; }
      }
      store.saveInstructions(instructions);
      json(res, 200, { instructions });
      return;
    }
    const instructionPick = /^\/api\/bindings\/([a-z0-9-]+)\/instruction$/.exec(path);
    if (instructionPick && method === "PUT") {
      const id = instructionPick[1] ?? "";
      const chosen = String(body.id ?? "").trim();
      if (chosen && !store.instructions().some(item => item.id === chosen)) { json(res, 400, { error: "没有这条指令" }); return; }
      json(res, 200, store.setPrefs(id, { instructionId: chosen }));
      return;
    }
    if (path === "/api/skills" && method === "PUT") {
      if (!Array.isArray(body.skills)) { json(res, 400, { error: "技能需要是列表" }); return; }
      const skills: Skill[] = [];
      for (const item of body.skills) {
        if (!item || typeof item !== "object") { json(res, 400, { error: "技能无效" }); return; }
        const name = String((item as { name?: unknown }).name ?? "").trim();
        const description = String((item as { description?: unknown }).description ?? "").trim();
        const text = String((item as { text?: unknown }).text ?? "").trim();
        const id = String((item as { id?: unknown }).id ?? "s" + (skills.length + 1)).replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "s" + (skills.length + 1);
        if (!name || !description || text.length < 1 || name.length > 40 || description.length > 200 || text.length > 8000) {
          json(res, 400, { error: "技能需要名称和用途，正文最多 8000 字" });
          return;
        }
        if (skills.some(saved => saved.id === id)) { json(res, 400, { error: "技能编号重复" }); return; }
        skills.push({ id, name, description, text });
        if (skills.length > 20) { json(res, 400, { error: "最多 20 个技能" }); return; }
      }
      store.saveSkills(skills);
      json(res, 200, { skills });
      return;
    }
    const skillPick = /^\/api\/bindings\/([a-z0-9-]+)\/skills$/.exec(path);
    if (skillPick && method === "PUT") {
      const id = skillPick[1] ?? "";
      if (!Array.isArray(body.ids)) { json(res, 400, { error: "技能需要是列表" }); return; }
      const known = new Set(store.skills().map(item => item.id));
      const ids: string[] = [];
      for (const item of body.ids) {
        const skillId = String(item ?? "").trim();
        if (!known.has(skillId)) { json(res, 400, { error: "没有这个技能" }); return; }
        if (!ids.includes(skillId)) ids.push(skillId);
        if (ids.length > 8) { json(res, 400, { error: "一个 agent 最多附加 8 个技能" }); return; }
      }
      json(res, 200, store.setPrefs(id, { skillIds: ids }));
      return;
    }
    if (path === "/api/subagents" && method === "PUT") {
      if (!Array.isArray(body.subagents)) { json(res, 400, { error: "子代理需要是列表" }); return; }
      const subagents: Subagent[] = [];
      for (const item of body.subagents) {
        if (!item || typeof item !== "object") { json(res, 400, { error: "子代理无效" }); return; }
        const name = String((item as { name?: unknown }).name ?? "").trim();
        const description = String((item as { description?: unknown }).description ?? "").trim();
        const text = String((item as { text?: unknown }).text ?? "").trim();
        const id = String((item as { id?: unknown }).id ?? "a" + (subagents.length + 1)).replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "a" + (subagents.length + 1);
        if (!name || !description || text.length < 1 || name.length > 40 || description.length > 200 || text.length > 8000) {
          json(res, 400, { error: "子代理需要名称和用途，正文最多 8000 字" });
          return;
        }
        if (subagents.some(saved => saved.id === id)) { json(res, 400, { error: "子代理编号重复" }); return; }
        subagents.push({ id, name, description, text });
        if (subagents.length > 20) { json(res, 400, { error: "最多 20 个子代理" }); return; }
      }
      store.saveSubagents(subagents);
      json(res, 200, { subagents });
      return;
    }
    const subagentPick = /^\/api\/bindings\/([a-z0-9-]+)\/subagents$/.exec(path);
    if (subagentPick && method === "PUT") {
      const id = subagentPick[1] ?? "";
      if (!Array.isArray(body.ids)) { json(res, 400, { error: "子代理需要是列表" }); return; }
      const known = new Set(store.subagents().map(item => item.id));
      const ids: string[] = [];
      for (const item of body.ids) {
        const subagentId = String(item ?? "").trim();
        if (!known.has(subagentId)) { json(res, 400, { error: "没有这个子代理" }); return; }
        if (!ids.includes(subagentId)) ids.push(subagentId);
        if (ids.length > 8) { json(res, 400, { error: "一个 agent 最多附加 8 个子代理" }); return; }
      }
      json(res, 200, store.setPrefs(id, { subagentIds: ids }));
      return;
    }
    if (path === "/api/hooks" && method === "PUT") {
      if (!Array.isArray(body.hooks)) { json(res, 400, { error: "钩子需要是列表" }); return; }
      const hooks: RequestHook[] = [];
      for (const item of body.hooks) {
        if (!item || typeof item !== "object") { json(res, 400, { error: "钩子无效" }); return; }
        const name = String((item as { name?: unknown }).name ?? "").trim();
        const match = String((item as { match?: unknown }).match ?? "").trim();
        const action = (item as { action?: unknown }).action === "block" ? "block" : "note";
        const note = String((item as { note?: unknown }).note ?? "").trim();
        const id = String((item as { id?: unknown }).id ?? "h" + (hooks.length + 1)).replace(/[^a-z0-9]/gi, "").slice(0, 40) || "h" + (hooks.length + 1);
        if (!name || name.length > 40 || match.length < 2 || match.length > 80 || note.length > 500) { json(res, 400, { error: "钩子需要名称，匹配文字 2 到 80 个字符" }); return; }
        if (action === "note" && !note) { json(res, 400, { error: "加说明的钩子需要说明文字" }); return; }
        if (hooks.some(saved => saved.id === id)) { json(res, 400, { error: "钩子编号重复" }); return; }
        hooks.push({ id, name, match, action, ...(note ? { note } : {}) });
        if (hooks.length > 20) { json(res, 400, { error: "最多 20 个钩子" }); return; }
      }
      store.saveHooks(hooks);
      json(res, 200, { hooks });
      return;
    }
    const hookPick = /^\/api\/bindings\/([a-z0-9-]+)\/hooks$/.exec(path);
    if (hookPick && method === "PUT") {
      const id = hookPick[1] ?? "";
      if (!Array.isArray(body.ids)) { json(res, 400, { error: "钩子需要是列表" }); return; }
      const known = new Set(store.hooks().map(item => item.id));
      const ids: string[] = [];
      for (const item of body.ids) {
        const hookId = String(item ?? "").trim();
        if (!known.has(hookId)) { json(res, 400, { error: "没有这个钩子" }); return; }
        if (!ids.includes(hookId)) ids.push(hookId);
        if (ids.length > 8) { json(res, 400, { error: "一个 agent 最多附加 8 个钩子" }); return; }
      }
      json(res, 200, store.setPrefs(id, { hookIds: ids }));
      return;
    }
    if (path === "/api/model-map" && method === "PUT") {
      if (!Array.isArray(body.maps)) { json(res, 400, { error: "模型映射需要是列表" }); return; }
      const maps: ModelMap[] = [];
      for (const item of body.maps) {
        if (!item || typeof item !== "object") { json(res, 400, { error: "模型映射无效" }); return; }
        const from = String((item as { from?: unknown }).from ?? "").trim();
        const to = String((item as { to?: unknown }).to ?? "").trim();
        if (!from || from.length > 160 || to.length > 160 || from.includes("\n") || to.includes("\n")) {
          json(res, 400, { error: "映射的两边都要有名字，最多 160 个字符" });
          return;
        }
        if (from === to) { json(res, 400, { error: "映射的两边不能相同" }); return; }
        if (!resolveModel(store, to) && !poolOf(store, to)) { json(res, 400, { error: "映射的目标要是已有的来源模型或模型池" }); return; }
        if (maps.some(saved => saved.from === from)) { json(res, 400, { error: "同一个名字只能映射一次" }); return; }
        maps.push({ from, to });
        if (maps.length > 40) { json(res, 400, { error: "最多 40 条模型映射" }); return; }
      }
      json(res, 200, store.setSettings({ modelMap: maps }));
      return;
    }
    if (path === "/api/mcp-servers" && method === "PUT") {
      if (!Array.isArray(body.servers)) { json(res, 400, { error: "MCP 服务器需要是列表" }); return; }
      const servers: SavedMcp[] = [];
      for (const item of body.servers) {
        const normalized = normalizeMcp(item, "m" + (servers.length + 1));
        if ("error" in normalized) { json(res, 400, { error: normalized.error }); return; }
        if (servers.some(saved => saved.id === normalized.mcp.id)) { json(res, 400, { error: "MCP 编号重复" }); return; }
        servers.push(normalized.mcp);
        if (servers.length > 20) { json(res, 400, { error: "最多 20 个 MCP 服务器" }); return; }
      }
      store.saveMcps(servers);
      json(res, 200, { servers });
      return;
    }
    const mcpPick = /^\/api\/bindings\/([a-z0-9-]+)\/mcp$/.exec(path);
    if (mcpPick && method === "PUT") {
      const id = mcpPick[1] ?? "";
      if (id !== "codex" && id !== "claude") { json(res, 400, { error: "目前只给 ChatGPT 和 Claude Code 的增强启动附加 MCP" }); return; }
      if (!Array.isArray(body.ids)) { json(res, 400, { error: "MCP 需要是列表" }); return; }
      const known = new Set(store.mcps().map(item => item.id));
      const ids: string[] = [];
      for (const item of body.ids) {
        const mcpId = String(item ?? "").trim();
        if (!known.has(mcpId)) { json(res, 400, { error: "没有这个 MCP 服务器" }); return; }
        if (!ids.includes(mcpId)) ids.push(mcpId);
        if (ids.length > 8) { json(res, 400, { error: "一个 agent 最多附加 8 个 MCP 服务器" }); return; }
      }
      json(res, 200, store.setPrefs(id, { mcpIds: ids }));
      return;
    }

    const shortlistRoute = /^\/api\/agents\/([a-z0-9-]+)\/shortlist$/.exec(path);
    if (shortlistRoute && method === "PUT") {
      const id = shortlistRoute[1] ?? "";
      if (!LAUNCHERS[id]) { json(res, 404, { error: "这个 agent 不能单独设置" }); return; }
      const model = String(body.model ?? "");
      if (!store.catalog().some(item => item.providerId + "/" + item.model === model)) { json(res, 400, { error: "没有这个模型" }); return; }
      const cur = store.prefs(id).shortlist ?? [];
      const next = body.on === true ? (cur.includes(model) ? cur : [...cur, model]) : cur.filter(item => item !== model);
      if (next.length > 24) { json(res, 400, { error: "常用模型最多 24 个" }); return; }
      json(res, 200, store.setPrefs(id, { shortlist: next }));
      return;
    }

    const bindingEffort = /^\/api\/bindings\/([a-z0-9-]+)\/effort$/.exec(path);
    if (bindingEffort && method === "PUT") {
      const id = bindingEffort[1] ?? "";
      if (!LAUNCHERS[id]) { json(res, 404, { error: "这个 agent 不能单独设置" }); return; }
      const cur = store.binding(id);
      const level = String(body.effort ?? "");
      if (level && !(await levelsFor(id, cur ? `${cur.providerId}/${cur.model}` : undefined)).includes(level)) { json(res, 400, { error: "这个模型没有这一档（或者这个 agent 说不出这一档）" }); return; }
      json(res, 200, store.setPrefs(id, { effort: level }));
      return;
    }
    const bindingTier = /^\/api\/bindings\/([a-z0-9-]+)\/tiers\/([a-z0-9-]+)$/.exec(path);
    if (bindingTier && (method === "PUT" || method === "DELETE")) {
      const [, id = "", tier = ""] = bindingTier;
      if (!(LAUNCHERS[id]?.tiers ?? []).some(t => t.id === tier)) { json(res, 404, { error: "这个 agent 没有这一项" }); return; }
      if (method === "DELETE") { json(res, 200, store.setPrefs(id, { tiers: { [tier]: "" } })); return; }
      const name = `${String(body.providerId ?? "")}/${String(body.model ?? "")}`;
      if (!store.catalog().some(m => `${m.providerId}/${m.model}` === name)) { json(res, 400, { error: "没有这个模型" }); return; }
      json(res, 200, store.setPrefs(id, { tiers: { [tier]: name } }));
      return;
    }

    const launchMatch = /^\/api\/launch\/(codex|claude)$/.exec(path);
    if (launchMatch && (method === "POST" || method === "GET")) {
      const harness = launchMatch[1] as Harness;
      const label = harness === "codex" ? "ChatGPT" : "Claude Code";
      const made = await interactiveSpec(harness, {});
      if ("error" in made) { json(res, made.status, { error: made.error }); return; }
      const command = `${commandLine(made.spec)}; rm -rf ${JSON.stringify(made.sessionDir)}`;
      const shown = made.model || "Claude 原生模型 + 你加的模型";
      if (method === "POST") {
        await launchInTerminal(command, `EasySwitch（${label}）：${shown}（只在这个窗口生效，关掉窗口即回到原来的方式）`);
      }
      json(res, 200, { command, model: shown });
      return;
    }

    json(res, 404, { error: "unknown endpoint" });
  }

  async function serveStatic(res: ServerResponse, path: string): Promise<void> {
    const file = path === "/" ? "index.html" : path.slice(1);
    if (!/^(icons\/)?[a-z0-9._-]+$/i.test(file) || file.includes("..")) {
      json(res, 404, { error: "not found" });
      return;
    }
    try {
      const bytes = await readFile(WEB_DIR + file);
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(bytes);
    } catch {
      json(res, 404, { error: "not found" });
    }
  }

  const server = createServer(async (req, res) => {
    function rawModelOf(raw: string): string | undefined {
      try {
        const model = (JSON.parse(raw) as { model?: unknown }).model;
        return typeof model === "string" ? model : undefined;
      } catch {
        return undefined;
      }
    }
    function mappedRaw(raw: string): string {
      const named = modelOfBody(raw);
      if (!named) return raw;
      const target = mappedModel(store.settings().modelMap ?? [], named);
      if (target === named) return raw;
      rememberClientModel(req, rawModelOf(raw) ?? named);
      return withModel(raw, target);
    }
    const url = new URL(req.url ?? "/", "http://placeholder");
    const path = url.pathname;
    try {
      // DNS-rebinding guard: only our own loopback authority may talk to us.
      if (!allowedHosts.has(String(req.headers.host ?? ""))) {
        json(res, 421, { error: "unexpected host" });
        return;
      }
      if (path === "/health") {
        json(res, 200, { ok: true, service: "easyswitch", version: VERSION, port });
        return;
      }
      if (isChatgptPath(path)) {
        // The ChatGPT desktop app, pointed here through the launcher: merged models, native traffic forwarded.
        await handleChatgpt(req, res, path, url.search, { store, secrets, log: pushLog });
        return;
      }
      if (req.method === "POST" && (path === "/v1/responses" || path === "/responses")) {
        const admitted = admitClient(req, res);
        if (!admitted) return;
        const raw = mappedRaw(await readBody(req));
        const responsesRoute = routeModel(store, modelOfBody(raw));
        await runWithPool(store, responsesRoute.exposed, res, (r, member, ctx) => handleResponses(req, r, member ? withModel(raw, member) : raw, { store, secrets, log: logFor(ctx, admitted.name) }), sessionFromHeaders(req.headers), responsesRoute.requested, await intentChoice(store, responsesRoute.exposed, raw, askIntent));
        return;
      }
      if (path === "/mcp") {
        await handleMcp(req, res, req.method === "POST" ? await readBody(req) : "", mcpDeps);
        return;
      }
      if (req.method === "GET" && (path === "/v1beta/models" || path === "/v1beta/openai/models")) {
        json(res, 200, listGeminiModels({ store, secrets, log: pushLog }));
        return;
      }
      const geminiMatch = req.method === "POST" ? GEMINI_PATH.exec(path) : null;
      if (geminiMatch) {
        const admitted = admitClient(req, res);
        if (!admitted) return;
        const raw = await readBody(req);
        const named = decodeURIComponent(geminiMatch[2] ?? "").replace(/^models\//, "");
        const target = mappedModel(store.settings().modelMap ?? [], named);
        if (target !== named) rememberClientModel(req, named);
        const geminiRoute = routeModel(store, target);
        await runWithPool(store, geminiRoute.exposed, res, (r, member, ctx) => {
          // The model is in the address, not the body.
          const rewrite = member ?? (target !== named ? target : undefined);
          const m = rewrite ? Object.assign([...geminiMatch], { index: geminiMatch.index, input: geminiMatch.input }) as unknown as RegExpExecArray : geminiMatch;
          if (rewrite) m[2] = `models/${encodeURIComponent(rewrite)}`;
          return handleGemini(req, r, m, raw, { store, secrets, log: logFor(ctx, admitted.name) });
        }, sessionFromHeaders(req.headers), geminiRoute.requested, await intentChoice(store, geminiRoute.exposed, raw, askIntent));
        return;
      }
      if (req.method === "POST" && (path === "/v1/chat/completions" || path === "/chat/completions")) {
        const admitted = admitClient(req, res);
        if (!admitted) return;
        const raw = mappedRaw(await readBody(req));
        const chatRoute = routeModel(store, modelOfBody(raw));
        await runWithPool(store, chatRoute.exposed, res, (r, member, ctx) => handleChatCompletions(req, r, member ? withModel(raw, member) : raw, { store, secrets, log: logFor(ctx, admitted.name) }), sessionFromHeaders(req.headers), chatRoute.requested, await intentChoice(store, chatRoute.exposed, raw, askIntent));
        return;
      }
      if (req.method === "POST" && (path === "/v1/messages/count_tokens" || path === "/messages/count_tokens")) {
        await handleCountTokens(req, res, await readBody(req), { store, secrets, log: pushLog });
        return;
      }
      if (req.method === "POST" && (path === "/v1/messages" || path === "/messages")) {
        const admitted = admitClient(req, res);
        if (!admitted) return;
        const raw = mappedRaw(await readBody(req));
        const messagesRoute = routeModel(store, modelOfBody(raw));
        await runWithPool(store, messagesRoute.exposed, res, (r, member, ctx) => handleMessages(req, r, member ? withModel(raw, member) : raw, { store, secrets, log: logFor(ctx, admitted.name) }), sessionFromHeaders(req.headers), messagesRoute.requested, await intentChoice(store, messagesRoute.exposed, raw, askIntent));
        return;
      }
      if (req.method === "GET" && (path === "/v1/models" || path === "/models")) {
        // Claude Code's gateway model discovery sends Anthropic headers.
        const forClaude = req.headers["anthropic-version"] !== undefined;
        const caller = agentFromAuth(req.headers.authorization);
        const shortlist = caller === "chat" ? [] : store.prefs(caller).shortlist ?? [];
        const list = applyModelShortlist(listExposedModels(store, forClaude), shortlist, forClaude);
        if (forClaude && store.settings().claudeNative) {
          // Claude's own models first, then the ones EasySwitch adds, in one menu.
          const native = await nativeModels(req.headers);
          if (native.length) {
            const data = [...native, ...((list.data as unknown[]) ?? [])] as Array<{ id: string }>;
            json(res, 200, { data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
            return;
          }
        }
        json(res, 200, list);
        return;
      }
      if (path.startsWith("/api/")) {
        await api(req, res, path);
        return;
      }
      if (req.method === "GET") {
        await serveStatic(res, path);
        return;
      }
      json(res, 404, { error: "not found" });
    } catch (error) {
      if (!res.headersSent) json(res, 500, { error: String((error as Error).message ?? error) });
      else res.end();
    }
  });
  allowBoundPort((server.address() as { port: number } | null)?.port);
  server.on("listening", () => { allowBoundPort((server.address() as { port: number } | null)?.port); if (store.settings().keepAwake === true) syncWake(true); });
  server.on("close", () => { if (store.settings().keepAwake === true) stopWake(); });
  server.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://placeholder").pathname;
    // Only the ChatGPT app's WebSocket, and only from our own loopback authority.
    if (!isChatgptPath(path) || !allowedHosts.has(String(req.headers.host ?? ""))) {
      socket.destroy();
      return;
    }
    handleChatgptUpgrade(req, socket as import("node:net").Socket, head);
  });
  return server;
}
