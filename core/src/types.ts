// Shared data shapes. The JSON Schemas in contracts/ are the language-neutral
// source of truth; these types mirror them for the TypeScript core.

/** How the gateway reaches a provider for Responses traffic (Codex). */
export type ProviderRoute = "responses-native" | "chat-translate";

/** How the gateway reaches a provider for Anthropic Messages traffic (Claude Code). */
export type MessagesRoute = "anthropic-native" | "chat-translate";

export interface Provider {
  /** URL-safe slug; exposed model ids are `<id>/<upstream model>`. */
  id: string;
  name: string;
  /** OpenAI-compatible base URL, e.g. https://relay.example.com/v1 */
  baseUrl: string;
  /** Optional http proxy for this source. No username or password. */
  proxy?: string;
  /** Model used for probing and as the default binding. */
  defaultModel?: string;
  /** Model ids the provider listed the last time we asked. */
  models: string[];
  /** Chosen by the last probe unless the user pinned it. */
  route: ProviderRoute;
  routePinned: boolean;
  /** Chosen by the last probe: pass Claude Code's requests through, or translate. */
  messagesRoute?: MessagesRoute;
  /**
   * Where the provider serves the Anthropic Messages API, when it differs from
   * `baseUrl` (DeepSeek, for example, serves it under /anthropic).
   */
  anthropicBaseUrl?: string;
  /** Whether the provider accepts `stream_options.include_usage`. */
  streamUsage: boolean;
  /** Overrides the built-in guess about how this provider takes a thinking level (true: Chat's reasoning_effort, false: never send one). */
  reasoningEffort?: boolean;
  /** Thinking levels the user says a model on this provider has, by model id. Overrides what EasySwitch knows. */
  modelEfforts?: Record<string, string[]>;
  /** This provider is Xiaomi's MiMo Free endpoint: no key, a bootstrapped JWT and a required system marker (see mimo-free.ts). */
  mimoFree?: boolean;
  probe?: ProbeReport;

  /** This provider is a ChatGPT plan reached through "Sign in with ChatGPT": the key is a renewed OAuth token, not a stored key. */
  plan?: { kind: "chatgpt" | "codex" | "copilot"; accountId: string };
  /** How the user pays: per token (default) or a flat subscription, where per-call cost is not meaningful. */
  billing?: "usage" | "subscription";
  /** The user's own prices (USD per 1M tokens) by model id; they win over the built-in table. */
  prices?: Record<string, Rates>;
  /** Icon chosen when the provider was added (from its preset); otherwise derived from the address. */
  icon?: string;
  /**
   * Values for `{placeholders}` in the addresses (Azure resource name, Cloudflare
   * account id…). Filled in by the user when adding the provider.
   */
  urlParams?: Record<string, string>;
  /** How this provider differs from plain "Bearer key on /chat/completions". */
  wire?: WireConfig;
  /**
   * The key pool, tried in order. Absent on providers saved before pools:
   * those have one implicit key stored under the provider id (see keypool.ts).
   */
  keys?: ProviderKey[];
  createdAt: string;
}

/** A saved set of every agent's settings (main model, thinking level, other models), to switch back to in one click. */
export interface Profile {
  id: string;
  name: string;
  bindings: HarnessBinding[];
  prefs: Record<string, { effort?: string; tiers?: Record<string, string>; instructionId?: string; skillIds?: string[]; subagentIds?: string[]; hookIds?: string[]; mcpIds?: string[] }>;
  createdAt: string;
}

/** A model pool: one name for several places to get the model from (see pools.ts). */
export interface Pool {
  id: string;
  name: string;
  strategy: "order" | "rotate" | "fastest" | "usage" | "week" | "weight" | "pace";
  /** `<provider>/<model>`, in the order they are tried under "order". */
  members: string[];
  /** Relative priority for the "weight" strategy. Missing members count as 1. */
  weights?: Record<string, number>;
  /** Weekly token budget the user set for the "pace" strategy. This is not a provider quota. */
  pace?: Record<string, number>;
  /** A saved model reads the latest user message and names which member to try first. */
  intent?: { judge: string; rules: Array<{ text: string; member: string }> };
  /** One-star model name pattern, such as claude-*. Empty means the pool is only addressed as pool/<id>. */
  pattern?: string;
  /** Model names this pool claims alone. Each item is exact or has one star, and beats other pools' patterns. */
  exclusive?: string[];
  /** Once a session succeeds, keep that member even when it later fails. Absent means try it first, then move on. */
  pin?: "strict";
  createdAt: string;
}

/** USD per million tokens. */
export interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Wire-level differences a provider may have; all optional, all plain data. */
export interface WireConfig {
  /** Header that carries the key; default "authorization". */
  authHeader?: string;
  /** "bearer" sends `Bearer <key>`; "raw" sends the key as is (api-key, x-goog-api-key). */
  authScheme?: "bearer" | "raw";
  /** Extra fixed headers. */
  headers?: Record<string, string>;
  /** Extra query parameters on every call (Azure's api-version on older APIs). */
  query?: Record<string, string>;
  /** Path overrides per call kind, relative to the base address. */
  paths?: Partial<Record<"chat" | "responses" | "messages" | "models", string>>;
}

/** One key (one account, one subscription) of a provider. The secret itself lives in the Keychain. */
export interface ProviderKey {
  id: string;
  label: string;
  enabled: boolean;
  addedAt: string;
  lastUsedAt?: string;
  /** After an auth, quota or rate-limit failure the key rests until then; others go first. */
  restUntil?: string;
  lastError?: { at: string; status: number; reason: string };
  /** Optional http proxy for this key. It wins over the source proxy. */
  proxy?: string;
}

export type ProbeStatus = "pass" | "fail" | "skip";

export interface ProbeCheck {
  id: "models" | "chat" | "chat-stream" | "tools" | "responses" | "messages";
  label: string;
  status: ProbeStatus;
  latencyMs?: number;
  detail: string;
}

export interface ProbeReport {
  at: string;
  model: string;
  checks: ProbeCheck[];
  recommendedRoute: ProviderRoute;
  recommendedMessagesRoute?: MessagesRoute;
}

/**
 * One of the user's own subscription logins for a harness. The login itself
 * lives in a directory EasySwitch created for it (CODEX_HOME / CLAUDE_CONFIG_DIR),
 * never in the harness's global config; starting a session with that directory
 * is the whole mechanism. Everything stays on this Mac.
 */
export interface Account {
  id: string;
  harness: "codex" | "claude";
  label: string;
  /** Absolute path of this account's isolated home. */
  home: string;
  enabled: boolean;
  addedAt: string;
  lastUsedAt?: string;
  /** Marked as out of quota until then; auto-pick skips it, and it comes back by itself. */
  restUntil?: string;
  /** Optional http proxy for this account's own launch. No username or password. */
  proxy?: string;
}

/** Switches that apply to every launch. */
export interface MaskRule {
  id: string;
  /** Literal text to find. At least 4 characters. */
  find: string;
  /** Stop the request instead of replacing the text. */
  block?: boolean;
  /** Replace the text with *** and do not put it back in the reply. */
  redact?: boolean;
}

export interface Instruction {
  id: string;
  name: string;
  text: string;
}

/** A conditional check on user text. It is not written into an agent directory. */
export interface RequestHook {
  id: string;
  name: string;
  match: string;
  action: "block" | "note";
  note?: string;
}

/** A role description carried only by augmented requests. It is not installed into an agent directory. */
export interface Subagent {
  id: string;
  name: string;
  description: string;
  text: string;
}

/** A skill carried only by augmented requests. It is not installed into an agent directory. */
export interface Skill {
  id: string;
  name: string;
  /** When the skill should be used. */
  description: string;
  text: string;
}

/** An MCP server attached to one augmented launch. No headers, env, or tokens. */
export interface SavedMcp {
  id: string;
  name: string;
  transport: "http" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
}

/** A named gateway client. The token is stored only as a hash. */
export interface ClientAccess {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  dailyTokens?: number;
  dailyUsd?: number;
  weeklyTokens?: number;
  weeklyUsd?: number;
  monthlyTokens?: number;
  monthlyUsd?: number;
}

export interface Settings {
  /** Augmented sessions get the EasySwitch MCP server, so any agent can hand work to the others. */
  agentCalls: boolean;
  /** Claude Code sessions keep the user's own Claude login, so Claude's own models and ours share one menu. */
  claudeNative: boolean;
  /** Literals replaced before a request leaves and restored in a successful reply. */
  mask?: MaskRule[];
  /** Client-facing model names sent on as another catalog model. */
  modelMap?: Array<{ from: string; to: string }>;
  /** How translated replies present thinking. Absent means leave the reply unchanged. */
  think?: "keep" | "strip" | "show";
  /** Fields set or removed on requests sent to an external source. */
  paramRules?: Array<{ path: string; op: "set" | "delete"; value?: string | number | boolean | null }>;
  /** Where usage records are posted. No prompt or key is included. */
  otlpUrl?: string;
  /** Context window in tokens, keyed by provider/model. */
  contextWindows?: Record<string, number>;
  /** Keep this Mac from idle sleep while EasySwitch is running. */
  keepAwake?: boolean;
  /** Augmented sessions may call web_search. The key is not stored here. */
  webSearch?: boolean;
  /** Augmented sessions may call generate_image through a source that is already saved. */
  imageGen?: boolean;
  /** `provider/model` for that image call. Not a key. */
  imageModel?: string;
  /** `provider/model` that can see images. Not a key. Empty means no image descriptions. */
  visionModel?: string;
  /** Catalog ids that cannot see images, so a saved vision model describes pictures first. */
  blindModels?: string[];
  /** Daily recorded-estimate reminder in USD. Not a provider quota or bill. */
  spendAlertUsd?: number;
}

/** How money is shown: USD as priced, or converted at the user's own rate. */
export interface DisplaySettings {
  currency: "USD" | "CNY";
  /** CNY per USD, chosen by the user; there is no live exchange rate here. */
  usdToCny: number;
}

/** How "auto" picks an account. Off unless the user switched it on. */
export interface AccountSettings {
  /** The user turned on automatic account choice after reading the terms notice. */
  autoPick: boolean;
  /** How long a "hit the limit" mark lasts when the user gives no time, in hours. */
  defaultRestHours: number;
}

/** Which provider model a harness uses in an EasySwitch session. */
export type Harness = string;

export interface HarnessBinding {
  harness: Harness;
  providerId: string;
  model: string;
}

export interface GatewayLogEntry {
  at: string;
  /** The exposed model id, `<provider>/<model>`. */
  model: string;
  providerId?: string;
  route: ProviderRoute | MessagesRoute;
  /** The agent that made the call: "codex", "claude", or another agent's id; "chat" when unknown. */
  harness?: string;
  /** Client name for a presented access token. Never the token. */
  client?: string;
  sessionId?: string;
  status: number;
  ms: number;
  /** Through a model pool: which pool, and which try this was out of how many. */
  pool?: string;
  attempt?: number;
  attempts?: number;
  /** Why a pool ordered its sources this way. No source name, key, or token. */
  poolReason?: string;
  /** Token usage when the upstream reported it; absent on passthrough routes. */
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  /** What the translation could not carry (`tool:web_search`, ...). */
  dropped?: string[];
  /** Which key of the provider's pool answered. */
  keyId?: string;
  /** Why that key was chosen. Never a key id, label, or secret. */
  keyNote?: string;
  /** Estimated USD at the vendor's pay-as-you-go price when the call was made; absent when unpriced or on a subscription. */
  costUsd?: number;
  /** Why there is no cost: the provider is a flat subscription, or no price is known for the model. */
  costNote?: "subscription" | "unpriced";
  /** Short failure or recovery description. */
  note?: string;
  /** Catalog model an alias was sent to. Not a key or token. */
  mappedTo?: string;
}

/** A running augmented session, read from the process table. */
export interface SessionInfo {
  pid: number;
  harness: Harness;
  model?: string;
  startedAt?: string;
  /** Short id shared with the gateway log. Not a token. */
  sessionId?: string;
  recordedCostUsd?: number;
}

/** A provider the user can add with one click. */
export interface ProviderPreset {
  id: string;
  name: string;
  icon: string;
  baseUrl: string;
  anthropicBaseUrl?: string;
  defaultModel?: string;
  keyUrl?: string;
  /** One line of guidance shown under the preset (where to get a key, etc.). */
  note?: string;
  /** Group heading in the picker. */
  category?: string;
  /** Placeholders in baseUrl / anthropicBaseUrl the user has to fill in. */
  urlParams?: Array<{ key: string; label: string; example?: string }>;
  wire?: WireConfig;
  /** Models this preset serves when none can be discovered (a keyless endpoint with a fixed list). */
  models?: string[];
}
