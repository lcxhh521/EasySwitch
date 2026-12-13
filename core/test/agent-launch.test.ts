import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { commandLine, hasLauncher, LAUNCHERS, materialize, newSessionDir, runHeadless } from "../src/agent-launch.ts";
import { listExposedModels, missingModelMessage, resolveModel } from "../src/gateway.ts";
import { createSecretStore } from "../src/secrets.ts";
import { createEasySwitchServer } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { startMockRelay } from "./mock-relay.ts";

process.env.EASYSWITCH_SECRETS = "memory";

const DSH = "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh";

let relay: Awaited<ReturnType<typeof startMockRelay>>;
let server: Server;
let port: number;
let providerId: string;

before(async () => {
  relay = await startMockRelay(0, { apiKey: "relay-key" });
  port = await new Promise<number>(resolve => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const p = (probe.address() as { port: number }).port;
      probe.close(() => resolve(p));
    });
  });
  server = createEasySwitchServer({ store: new Store(mkdtempSync(join(tmpdir(), "es-agent-store-"))), secrets: createSecretStore(), port });
  await new Promise<void>(r => server.listen(port, "127.0.0.1", r));
  const created = (await fetch(`http://127.0.0.1:${port}/api/providers`, {
    method: "POST", headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ name: "mock-relay", baseUrl: relay.baseUrl, apiKey: "relay-key" }),
  }).then(r => r.json())) as { id: string };
  providerId = created.id;
});

after(() => {
  server.closeAllConnections(); server.close();
  relay.server.closeAllConnections(); relay.server.close();
});

test("each launcher says what it can do, and which forms were run against the real program", () => {
  assert.deepEqual(hasLauncher("dsh"), { interactive: false, headless: true, verified: true, efforts: [], anyEffort: true, tiers: [] });
  assert.deepEqual(hasLauncher("claude")?.efforts, ["low", "medium", "high", "xhigh", "max"], "agents with their own setting use their own words");
  assert.equal(hasLauncher("qwen-code")?.verified, false, "documented but not yet run here");
  assert.equal(hasLauncher("doubao"), undefined);
});

test("launch specs pass the gateway address, token and model per process, and clear nothing global", () => {
  const input = { bin: "/bin/qwen", port: 18765, model: "ds/deepseek-chat", token: "es-session-qwencode-x", sessionDir: "/tmp/s" };
  const spec = LAUNCHERS["qwen-code"]!.interactive!(input);
  assert.deepEqual(spec.env, { OPENAI_BASE_URL: "http://127.0.0.1:18765/v1", OPENAI_API_KEY: "es-session-qwencode-x", OPENAI_MODEL: "ds/deepseek-chat" });
  assert.match(commandLine(spec), /^env OPENAI_BASE_URL='http:\/\/127\.0\.0\.1:18765\/v1' .* '\/bin\/qwen'$/);
  const oc = JSON.parse(LAUNCHERS.opencode!.headless!({ ...input, task: "x" }).env.OPENCODE_CONFIG_CONTENT!) as { provider: { easyswitch: { options: { baseURL: string } } } };
  assert.equal(oc.provider.easyswitch.options.baseURL, "http://127.0.0.1:18765/v1");
  const aider = LAUNCHERS.aider!.headless!({ ...input, task: "fix it" });
  assert.deepEqual(aider.args.slice(-4), ["--message", "fix it", "--yes-always", "--no-auto-commits"]);
});

test("a dsh patch is written under the private session directory, not under ~/.dsh", () => {
  const dir = newSessionDir();
  const spec = LAUNCHERS.dsh!.headless!({ bin: DSH, port: 1, model: "p/m", token: "t", sessionDir: dir, task: "x" });
  materialize(spec, dir);
  assert.ok(existsSync(join(dir, "patch.yml")));
  assert.equal(spec.env.DSH_HOME, join(dir, "dsh-home"), "a private DSH_HOME, so ~/.dsh is untouched");
});

test("a Pi launch writes models and settings only under its private agent dir", () => {
  const dir = newSessionDir();
  const token = "es-session-pi-secret";
  const input = { bin: "/bin/pi", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.pi!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "pi-agent");
  assert.equal(spec.env.PI_CODING_AGENT_DIR, home);
  assert.deepEqual(spec.args, ["--provider", "easyswitch", "--model", "ds/deepseek-chat"]);
  const models = JSON.parse(readFileSync(join(home, "models.json"), "utf8")) as {
    providers: { easyswitch: { baseUrl: string; api: string; apiKey: string; compat: { thinkingFormat: string }; models: Array<{ id: string; reasoning: boolean }> } };
  };
  assert.equal(models.providers.easyswitch.baseUrl, "http://127.0.0.1:18765/v1");
  assert.equal(models.providers.easyswitch.api, "openai-completions");
  assert.equal(models.providers.easyswitch.apiKey, token);
  assert.equal(models.providers.easyswitch.compat.thinkingFormat, "openai");
  assert.deepEqual(models.providers.easyswitch.models, [{ id: "ds/deepseek-chat", reasoning: true, thinkingLevelMap: { xhigh: "xhigh", max: "max" } }]);
  const settings = readFileSync(join(home, "settings.json"), "utf8");
  assert.deepEqual(JSON.parse(settings), { defaultProvider: "easyswitch", defaultModel: "ds/deepseek-chat" });
  assert.equal(settings.includes(token), false, "the token stays out of settings.json");
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes("/.pi"), false);
  assert.equal(dumped.includes("~/.pi"), false);
  const headless = LAUNCHERS.pi!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["--provider", "easyswitch", "--model", "ds/deepseek-chat", "--thinking", "high", "--no-session", "-p", "ping"]);
  assert.equal(hasLauncher("pi")?.verified, false);
  assert.equal(hasLauncher("pi")?.headless, true);
});

test("a Kimi Code launch writes config only under its private KIMI_CODE_HOME", () => {
  const dir = newSessionDir();
  const token = "es-session-kimi-secret";
  const input = { bin: "/bin/kimi", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS["kimi-cli"]!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "kimi-home");
  assert.equal(spec.env.KIMI_CODE_HOME, home);
  assert.equal(spec.env.KIMI_DISABLE_TELEMETRY, "1");
  assert.deepEqual(spec.args, []);
  const config = readFileSync(join(home, "config.toml"), "utf8");
  assert.match(config, /default_model = "easyswitch"/);
  assert.match(config, /telemetry = false/);
  assert.match(config, /\[providers\.easyswitch\]/);
  assert.match(config, /type = "openai"/);
  assert.match(config, /base_url = "http:\/\/127\.0\.0\.1:18765\/v1"/);
  assert.match(config, /api_key = "es-session-kimi-secret"/);
  assert.match(config, /\[models\."easyswitch"\]/);
  assert.match(config, /provider = "easyswitch"/);
  assert.match(config, /model = "ds\/deepseek-chat"/);
  assert.match(config, /max_context_size = 262144/);
  assert.equal(config.includes("[thinking]"), false);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".kimi-code"), false);
  assert.equal(dumped.includes("~/.kimi"), false);
  const headless = LAUNCHERS["kimi-cli"]!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["-p", "ping"]);
  const headlessConfig = headless.files![join(home, "config.toml")]!;
  assert.match(headlessConfig, /\[thinking\]\nenabled = true\neffort = "high"/);
  assert.equal(headless.args.includes("-m"), false, "the model comes from the private config, not -m");
  assert.equal(hasLauncher("kimi-cli")?.verified, false);
  assert.equal(hasLauncher("kimi-cli")?.headless, true);
  assert.deepEqual(hasLauncher("kimi-cli")?.efforts, ["low", "medium", "high", "xhigh", "max"]);
});

test("an Oh My Pi launch writes models and roles only under its private agent dir", () => {
  const dir = newSessionDir();
  const token = "es-session-omp-secret";
  const input = { bin: "/bin/omp", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.omp!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "omp-agent");
  assert.equal(spec.env.PI_CODING_AGENT_DIR, home);
  assert.equal(spec.env.PI_CONFIG_DIR, undefined);
  assert.deepEqual(spec.args, ["--model", "easyswitch/ds/deepseek-chat"]);
  const models = readFileSync(join(home, "models.yml"), "utf8");
  assert.match(models, /providers:\n  easyswitch:\n    baseUrl: "http:\/\/127\.0\.0\.1:18765\/v1"/);
  assert.match(models, /apiKey: "es-session-omp-secret"/);
  assert.match(models, /api: openai-completions/);
  assert.match(models, /authHeader: true/);
  assert.match(models, /- id: "ds\/deepseek-chat"\n        reasoning: true\n        compat:\n          thinkingFormat: openai\n          supportsReasoningEffort: true/);
  assert.equal(models.includes("contextWindow"), false);
  const config = readFileSync(join(home, "config.yml"), "utf8");
  assert.equal(config, 'modelRoles:\n  default: "easyswitch/ds/deepseek-chat"\n');
  assert.equal(config.includes(token), false, "the token stays out of config.yml");
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes("/.omp"), false);
  assert.equal(dumped.includes("~/.omp"), false);
  const headless = LAUNCHERS.omp!.headless!({ ...input, task: "ping", effort: "high", tiers: { small: "b/tiny" } });
  assert.deepEqual(headless.args, ["--model", "easyswitch/ds/deepseek-chat", "--smol", "easyswitch/b/tiny", "--thinking", "high", "-p", "ping"]);
  const headlessModels = headless.files![join(home, "models.yml")]!;
  assert.match(headlessModels, /- id: "b\/tiny"/);
  const headlessConfig = headless.files![join(home, "config.yml")]!;
  assert.match(headlessConfig, /default: "easyswitch\/ds\/deepseek-chat"/);
  assert.match(headlessConfig, /smol: "easyswitch\/b\/tiny"/);
  assert.match(headlessConfig, /tiny: "easyswitch\/b\/tiny"/);
  assert.equal(hasLauncher("omp")?.verified, false);
  assert.equal(hasLauncher("omp")?.headless, true);
  assert.deepEqual(hasLauncher("omp")?.efforts, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
});

test("a Droid launch writes customModels only under its private FACTORY_HOME_OVERRIDE", () => {
  const dir = newSessionDir();
  const token = "es-session-droid-secret";
  const input = { bin: "/bin/droid", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.droid!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "factory-home");
  assert.equal(spec.env.FACTORY_HOME_OVERRIDE, home);
  assert.deepEqual(spec.args, []);
  const settings = JSON.parse(readFileSync(join(home, ".factory", "settings.json"), "utf8")) as {
    model: string;
    reasoningEffort?: string;
    customModels: Array<Record<string, unknown>>;
  };
  assert.equal(settings.model, "custom:EasySwitch-0");
  assert.equal(settings.reasoningEffort, undefined);
  assert.equal(settings.customModels.length, 1);
  const entry = settings.customModels[0]!;
  assert.equal(entry.id, "custom:EasySwitch-0");
  assert.equal(entry.displayName, "EasySwitch");
  assert.equal(entry.model, "ds/deepseek-chat");
  assert.equal(entry.baseUrl, "http://127.0.0.1:18765/v1");
  assert.equal(entry.apiKey, token);
  assert.equal(entry.provider, "generic-chat-completion-api");
  assert.equal(entry.noImageSupport, false);
  assert.equal(entry.reasoningEffort, undefined);
  assert.equal("maxOutputTokens" in entry, false);
  assert.equal("maxContextLimit" in entry, false);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes("/.factory"), false);
  assert.equal(dumped.includes("~/.factory"), false);
  const headless = LAUNCHERS.droid!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["exec", "--model", "custom:EasySwitch-0", "ping"]);
  assert.equal(headless.args.includes("-r"), false);
  const headlessSettings = JSON.parse(headless.files![join(home, ".factory", "settings.json")]!) as {
    model: string;
    reasoningEffort: string;
    customModels: Array<{ reasoningEffort: string }>;
  };
  assert.equal(headlessSettings.model, "custom:EasySwitch-0");
  assert.equal(headlessSettings.reasoningEffort, "high");
  assert.equal(headlessSettings.customModels[0]!.reasoningEffort, "high");
  assert.equal(hasLauncher("droid")?.verified, false);
  assert.equal(hasLauncher("droid")?.headless, true);
  assert.deepEqual(hasLauncher("droid")?.efforts, ["off", "low", "medium", "high"]);
  assert.deepEqual(hasLauncher("droid")?.tiers, []);
});

test("a Cline launch writes its provider only under its private CLINE_DIR", () => {
  const dir = newSessionDir();
  const token = "es-session-cline-secret";
  const input = { bin: "/bin/cline", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.cline!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "cline-home");
  assert.equal(spec.env.CLINE_DIR, home);
  assert.deepEqual(spec.args, []);
  const providers = JSON.parse(readFileSync(join(home, "data", "settings", "providers.json"), "utf8")) as {
    version: number;
    lastUsedProvider: string;
    providers: Record<string, { settings: Record<string, unknown>; tokenSource: string; updatedAt: string }>;
  };
  assert.equal(providers.version, 1);
  assert.equal(providers.lastUsedProvider, "openai-compatible");
  const settings = providers.providers["openai-compatible"]!.settings;
  assert.equal(settings.provider, "openai-compatible");
  assert.equal(settings.apiKey, token);
  assert.equal(settings.model, "ds/deepseek-chat");
  assert.equal(settings.baseUrl, "http://127.0.0.1:18765/v1");
  assert.equal(settings.reasoning, undefined);
  assert.equal(providers.providers["openai-compatible"]!.tokenSource, "manual");
  const models = JSON.parse(readFileSync(join(home, "data", "settings", "models.json"), "utf8")) as {
    providers: Record<string, { provider: { name: string; baseUrl: string; defaultModelId: string }; models: Record<string, { capabilities: string[] }> }>;
  };
  const entry = models.providers["openai-compatible"]!;
  assert.equal(entry.provider.name, "EasySwitch");
  assert.equal(entry.provider.baseUrl, "http://127.0.0.1:18765/v1");
  assert.equal(entry.provider.defaultModelId, "ds/deepseek-chat");
  assert.deepEqual(entry.models["ds/deepseek-chat"]!.capabilities, ["streaming", "tools", "images", "reasoning"]);
  assert.equal(JSON.stringify(models).includes("contextWindow"), false);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes("/.cline"), false);
  assert.equal(dumped.includes("~/.cline"), false);
  const headless = LAUNCHERS.cline!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["--thinking", "high", "ping"]);
  const headlessProviders = JSON.parse(headless.files![join(home, "data", "settings", "providers.json")]!) as {
    providers: Record<string, { settings: { reasoning: { enabled: boolean; effort: string } } }>;
  };
  assert.deepEqual(headlessProviders.providers["openai-compatible"]!.settings.reasoning, { enabled: true, effort: "high" });
  const off = LAUNCHERS.cline!.interactive!({ ...input, effort: "none" });
  const offProviders = JSON.parse(off.files![join(home, "data", "settings", "providers.json")]!) as {
    providers: Record<string, { settings: { reasoning: { enabled: boolean; effort?: string } } }>;
  };
  assert.deepEqual(offProviders.providers["openai-compatible"]!.settings.reasoning, { enabled: false });
  assert.deepEqual(off.args, ["--thinking", "none"]);
  assert.equal(hasLauncher("cline")?.verified, false);
  assert.equal(hasLauncher("cline")?.headless, true);
  assert.deepEqual(hasLauncher("cline")?.efforts, ["none", "low", "medium", "high", "xhigh"]);
});

test("a Goose launch writes its custom provider only under its private GOOSE_PATH_ROOT", () => {
  const dir = newSessionDir();
  const token = "es-session-goose-secret";
  const input = { bin: "/bin/goose", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.goose!.interactive!(input);
  materialize(spec, dir);
  const root = join(dir, "goose-root");
  assert.equal(spec.env.GOOSE_PATH_ROOT, root);
  assert.equal(root.startsWith("/"), true);
  assert.equal(spec.env.GOOSE_PROVIDER, "easyswitch");
  assert.equal(spec.env.GOOSE_MODEL, "ds/deepseek-chat");
  assert.equal(spec.env.GOOSE_DISABLE_KEYRING, "1");
  assert.deepEqual(spec.args, ["session"]);
  const provider = JSON.parse(readFileSync(join(root, "config", "custom_providers", "easyswitch.json"), "utf8")) as {
    name: string; engine: string; display_name: string; api_key_env: string; base_url: string;
    headers: { Authorization: string }; requires_auth: boolean; skip_canonical_filtering: boolean;
    dynamic_models: boolean; models: Array<{ name: string; reasoning: boolean; context_limit?: number }>;
  };
  assert.equal(provider.name, "easyswitch");
  assert.equal(provider.engine, "openai");
  assert.equal(provider.display_name, "EasySwitch");
  assert.equal(provider.api_key_env, "");
  assert.equal(provider.base_url, "http://127.0.0.1:18765/v1");
  assert.equal(provider.headers.Authorization, `Bearer ${token}`);
  assert.equal(provider.requires_auth, false);
  assert.equal(provider.skip_canonical_filtering, true);
  assert.equal(provider.dynamic_models, false);
  assert.deepEqual(provider.models, [{ name: "ds/deepseek-chat", reasoning: false }]);
  assert.equal(provider.models[0]!.context_limit, undefined);
  const yaml = readFileSync(join(root, "config", "config.yaml"), "utf8");
  assert.equal(yaml.includes(token), false);
  assert.match(yaml, /active_provider: easyswitch/);
  assert.match(yaml, /model: "ds\/deepseek-chat"/);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".config/goose"), false);
  assert.equal(dumped.includes("Application Support"), false);
  const headless = LAUNCHERS.goose!.headless!({ ...input, task: "ping" });
  assert.deepEqual(headless.args, ["run", "--no-session", "-t", "ping"]);
  const thinking = LAUNCHERS.goose!.interactive!({ ...input, model: "oa/gpt-5.4" });
  const thinkingProvider = JSON.parse(thinking.files![join(root, "config", "custom_providers", "easyswitch.json")]!) as { models: Array<{ reasoning: boolean }> };
  assert.equal(thinkingProvider.models[0]!.reasoning, true);
  assert.equal(hasLauncher("goose")?.verified, false);
  assert.equal(hasLauncher("goose")?.headless, true);
  assert.deepEqual(hasLauncher("goose")?.efforts, []);
  assert.equal(hasLauncher("goose")?.anyEffort, true);
});

test("a Crush launch writes crush.json only under its private config and data dirs", () => {
  const dir = newSessionDir();
  const token = "es-session-crush-secret";
  const input = { bin: "/bin/crush", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.crush!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "crush-home");
  assert.equal(spec.env.CRUSH_CLEAN, "true");
  assert.equal(spec.env.CRUSH_GLOBAL_CONFIG, join(home, "config"));
  assert.equal(spec.env.CRUSH_GLOBAL_DATA, join(home, "data"));
  assert.equal(spec.env.CRUSH_DATA_DIR, join(home, "project"));
  assert.deepEqual(spec.args, []);
  for (const path of [join(home, "config", "crush.json"), join(home, "data", "crush.json")]) {
    const config = JSON.parse(readFileSync(path, "utf8")) as {
      providers: { easyswitch: { type: string; base_url: string; api_key: string; models: Array<{ id: string; context_window: number; reasoning: { thinking: string } }> } };
      models: { large: { provider: string; model: string; reasoning_effort?: string }; small?: { model: string } };
    };
    assert.equal(config.providers.easyswitch.type, "openai-compat");
    assert.equal(config.providers.easyswitch.base_url, "http://127.0.0.1:18765/v1");
    assert.equal(config.providers.easyswitch.api_key, token);
    assert.equal(config.providers.easyswitch.models[0]!.id, "ds/deepseek-chat");
    assert.equal(config.providers.easyswitch.models[0]!.context_window, 200000);
    assert.equal(config.providers.easyswitch.models[0]!.reasoning.thinking, "toggleable");
    assert.equal(config.models.large.provider, "easyswitch");
    assert.equal(config.models.large.model, "ds/deepseek-chat");
    assert.equal(config.models.large.reasoning_effort, undefined);
    assert.equal(config.models.small, undefined);
  }
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".config/crush"), false);
  assert.equal(dumped.includes(".local/share/crush"), false);
  const headless = LAUNCHERS.crush!.headless!({ ...input, task: "ping", effort: "high", tiers: { small: "b/tiny" } });
  assert.deepEqual(headless.args, ["run", "ping"]);
  const picked = JSON.parse(headless.files![join(home, "data", "crush.json")]!) as {
    providers: { easyswitch: { models: Array<{ id: string }> } };
    models: { large: { reasoning_effort: string }; small: { provider: string; model: string } };
  };
  assert.deepEqual(picked.providers.easyswitch.models.map(model => model.id), ["ds/deepseek-chat", "b/tiny"]);
  assert.equal(picked.models.large.reasoning_effort, "high");
  assert.deepEqual(picked.models.small, { provider: "easyswitch", model: "b/tiny" });
  assert.equal(hasLauncher("crush")?.verified, false);
  assert.equal(hasLauncher("crush")?.headless, true);
  assert.deepEqual(hasLauncher("crush")?.efforts, ["low", "medium", "high"]);
});

test("a Grok Build launch writes config.toml only under its private GROK_HOME", () => {
  const dir = newSessionDir();
  const token = "es-session-grok-secret";
  const input = { bin: "/bin/grok", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS["grok-build"]!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "grok-home");
  assert.equal(spec.env.GROK_HOME, home);
  assert.equal(spec.env.GROK_DISABLE_AUTOUPDATER, "1");
  assert.deepEqual(spec.args, ["-m", "easyswitch/ds/deepseek-chat"]);
  const config = readFileSync(join(home, "config.toml"), "utf8");
  assert.match(config, /\[models\]\ndefault = "easyswitch\/ds\/deepseek-chat"\n/);
  assert.equal(config.includes("default_reasoning_effort"), false);
  assert.match(config, /\[features\]\ncampaigns = false/);
  assert.match(config, /\[cli\]\nauto_update = false/);
  assert.match(config, /\[model\."easyswitch\/ds\/deepseek-chat"\]/);
  assert.match(config, /model = "ds\/deepseek-chat"/);
  assert.match(config, /name = "ds\/deepseek-chat"/);
  assert.match(config, /base_url = "http:\/\/127\.0\.0\.1:18765\/v1"/);
  assert.match(config, /api_key = "es-session-grok-secret"/);
  assert.match(config, /api_backend = "chat_completions"/);
  assert.match(config, /supports_reasoning_effort = true/);
  assert.match(config, /supports_backend_search = false/);
  assert.match(config, /reasoning_efforts = \["none", "minimal", "low", "medium", "high", "xhigh", "max"\]/);
  assert.equal(config.includes("context_window"), false);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes("/.grok"), false);
  assert.equal(dumped.includes("~/.grok"), false);
  const headless = LAUNCHERS["grok-build"]!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["-p", "ping", "-m", "easyswitch/ds/deepseek-chat", "--effort", "high"]);
  const picked = headless.files![join(home, "config.toml")]!;
  assert.match(picked, /default = "easyswitch\/ds\/deepseek-chat"\ndefault_reasoning_effort = "high"/);
  assert.equal(hasLauncher("grok-build")?.verified, false);
  assert.equal(hasLauncher("grok-build")?.headless, true);
  assert.deepEqual(hasLauncher("grok-build")?.efforts, ["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
});

test("a MiniMax Code launch writes config.yaml only under its private MINIMAX_DATA_DIR", () => {
  const dir = newSessionDir();
  const token = "es-session-minimax-secret";
  const input = { bin: "/bin/mcode", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS["minimax-code"]!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "minimax-home");
  assert.equal(spec.env.MINIMAX_DATA_DIR, home);
  assert.deepEqual(spec.args, []);
  const config = readFileSync(join(home, "config.yaml"), "utf8");
  assert.match(config, /defaultModel: "custom_provider:easyswitch\/ds~deepseek-chat"/);
  assert.equal(config.includes("defaultLightModel"), false);
  assert.equal(config.includes("defaultEffort"), false);
  assert.match(config, /custom_provider:\n {2}easyswitch:/);
  assert.match(config, /name: easyswitch/);
  assert.match(config, /kind: custom/);
  assert.match(config, /enabled: true/);
  assert.match(config, /api: anthropic-messages/);
  assert.match(config, /baseURL: "http:\/\/127\.0\.0\.1:18765"/);
  assert.equal(config.includes("/v1"), false);
  assert.match(config, /apiKey: "es-session-minimax-secret"/);
  assert.match(config, /authMode: api-key/);
  assert.match(config, /Authorization: "Bearer es-session-minimax-secret"/);
  assert.match(config, /User-Agent: minimax-code/);
  assert.match(config, /"ds~deepseek-chat":/);
  assert.match(config, /name: "ds\/deepseek-chat"/);
  assert.match(config, /reasoning: true/);
  assert.match(config, /effortOptions: \[low, medium, high, xhigh, max\]/);
  assert.equal(config.includes("none"), false);
  assert.match(config, /allowEmptySignature: true/);
  assert.equal(config.includes("context"), false);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".minimax"), false);
  assert.equal(dumped.includes("~/.minimax"), false);
  const headless = LAUNCHERS["minimax-code"]!.headless!({ ...input, task: "ping", effort: "high", tiers: { small: "b/tiny" } });
  assert.deepEqual(headless.args, ["exec", "--model", "custom_provider:easyswitch/ds~deepseek-chat", "--effort", "high", "ping"]);
  const picked = headless.files![join(home, "config.yaml")]!;
  assert.match(picked, /defaultModel: "custom_provider:easyswitch\/ds~deepseek-chat"/);
  assert.match(picked, /defaultLightModel: "custom_provider:easyswitch\/b~tiny"/);
  assert.match(picked, /defaultEffort: "high"/);
  assert.match(picked, /"b~tiny":/);
  assert.equal(picked.includes("context"), false);
  assert.equal(hasLauncher("minimax-code")?.verified, false);
  assert.equal(hasLauncher("minimax-code")?.headless, true);
  assert.deepEqual(hasLauncher("minimax-code")?.efforts, ["low", "medium", "high", "xhigh", "max"]);
});

test("a flattened MiniMax model id resolves back to its provider and model", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-flat-store-")));
  store.upsertProvider({
    id: "ds",
    name: "DeepSeek",
    baseUrl: "http://127.0.0.1:9/v1",
    models: ["deepseek-chat", "vendor/model"],
    route: "chat-translate",
    routePinned: true,
    streamUsage: false,
    createdAt: "2026-12-14T00:00:00.000Z",
  });
  const flat = resolveModel(store, "ds~deepseek-chat");
  assert.equal(flat?.provider.id, "ds");
  assert.equal(flat?.model, "deepseek-chat");
  const nested = resolveModel(store, "ds~vendor~model");
  assert.equal(nested?.provider.id, "ds");
  assert.equal(nested?.model, "vendor/model");
  assert.equal(resolveModel(store, "ds/deepseek-chat")?.model, "deepseek-chat");
  assert.equal(resolveModel(store, "missing~deepseek-chat"), undefined);
  assert.equal(resolveModel(store, "deepseek-chat")?.provider.id, "ds");
  assert.equal(resolveModel(store, "deepseek-chat")?.model, "deepseek-chat");
});

test("a bare model name resolves only when one provider lists it", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-bare-store-")));
  const provider = {
    baseUrl: "http://127.0.0.1:9/v1",
    models: ["shared"],
    route: "chat-translate" as const,
    routePinned: true,
    streamUsage: false,
    createdAt: "2026-12-14T00:00:00.000Z",
  };
  store.upsertProvider({ ...provider, id: "one", name: "One" });
  store.upsertProvider({ ...provider, id: "two", name: "Two" });
  assert.equal(resolveModel(store, "shared"), undefined);
  assert.match(missingModelMessage(store, "shared"), /one\/shared/);
  assert.match(missingModelMessage(store, "shared"), /two\/shared/);
  assert.equal(resolveModel(store, "missing"), undefined);
});

test("the model list offers a bare name only when it belongs to one provider", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-list-store-")));
  const base = { baseUrl: "http://127.0.0.1:9/v1", route: "chat-translate" as const, routePinned: true, streamUsage: false, createdAt: "2026-12-14T00:00:00.000Z" };
  store.upsertProvider({ ...base, id: "ds", name: "DeepSeek", models: ["deepseek-chat", "vendor/model"] });
  store.upsertProvider({ ...base, id: "other", name: "Other", models: ["deepseek-chat"] });
  const ids = (listExposedModels(store) as { data: Array<{ id: string }> }).data.map(item => item.id);
  assert.equal(ids.includes("deepseek-chat"), false);
  assert.equal(ids.includes("ds/vendor/model"), true);
  assert.equal(ids.includes("vendor/model"), false);
  store.upsertProvider({ ...base, id: "other", name: "Other", models: ["only-here"] });
  const again = (listExposedModels(store) as { data: Array<{ id: string; owned_by: string }> }).data;
  assert.equal(again.some(item => item.id === "only-here" && item.owned_by === "other"), true);
  assert.equal(again.some(item => item.id === "deepseek-chat" && item.owned_by === "ds"), true);
});



test("a Qoder CLI launch writes settings.json only under its private QODER_CONFIG_DIR", () => {
  const dir = newSessionDir();
  const token = "es-session-qoder-secret";
  const input = { bin: "/bin/qodercli", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS["qoder-cli"]!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "qoder-home");
  const settings = join(home, "settings.json");
  assert.equal(spec.env.QODER_CONFIG_DIR, home);
  assert.deepEqual(spec.args, ["--settings", settings, "--model", "easyswitch/ds/deepseek-chat"]);
  const config = JSON.parse(readFileSync(settings, "utf8")) as {
    providers: { easyswitch: { displayName: string; protocol: string; baseUrl: string; apiKey: string; model: string; models: Array<{ model: string; displayName: string; contextWindow?: number; maxOutputTokens?: number; capabilities: { tools: boolean; vision: boolean; thinking: { supportedEffortLevels: string[] } } }> } };
    model: { name: string; reasoningEffort?: string; preferences?: unknown };
  };
  const provider = config.providers.easyswitch;
  assert.equal(provider.displayName, "EasySwitch");
  assert.equal(provider.protocol, "openai");
  assert.equal(provider.baseUrl, "http://127.0.0.1:18765/v1");
  assert.equal(provider.apiKey, token);
  assert.equal(provider.model, "ds/deepseek-chat");
  assert.equal(provider.models[0]!.model, "ds/deepseek-chat");
  assert.equal(provider.models[0]!.displayName, "ds/deepseek-chat");
  assert.equal(provider.models[0]!.capabilities.tools, true);
  assert.equal(provider.models[0]!.capabilities.vision, false);
  assert.deepEqual(provider.models[0]!.capabilities.thinking.supportedEffortLevels, ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(provider.models[0]!.contextWindow, undefined);
  assert.equal(provider.models[0]!.maxOutputTokens, undefined);
  assert.equal(config.model.name, "easyswitch/ds/deepseek-chat");
  assert.equal(config.model.reasoningEffort, undefined);
  assert.equal(config.model.preferences, undefined);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".qoder"), false);
  assert.equal(dumped.includes("~/.qoder"), false);
  const headless = LAUNCHERS["qoder-cli"]!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["--settings", settings, "--model", "easyswitch/ds/deepseek-chat", "--reasoning-effort", "high", "-p", "ping"]);
  const picked = JSON.parse(headless.files![settings]!) as { model: { reasoningEffort: string; preferences: Record<string, { reasoning: { effort: string } }> } };
  assert.equal(picked.model.reasoningEffort, "high");
  assert.equal(picked.model.preferences["easyswitch/ds/deepseek-chat"]!.reasoning.effort, "high");
  assert.equal(hasLauncher("qoder-cli")?.verified, false);
  assert.equal(hasLauncher("qoder-cli")?.headless, true);
  assert.deepEqual(hasLauncher("qoder-cli")?.efforts, ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(hasLauncher("qoder-cn"), undefined);
});

test("a CodeBuddy launch writes models.json only under its private config directory", () => {
  const dir = newSessionDir();
  const token = "es-session-codebuddy-secret";
  const input = { bin: "/bin/codebuddy", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir, tiers: { small: "b/tiny", subagent: "c/helper" } };
  const spec = LAUNCHERS.codebuddy!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "codebuddy-home");
  const modelsPath = join(home, "models.json");
  const settingsPath = join(home, "settings.json");
  assert.equal(spec.env.WORKBUDDY_CONFIG_DIR, home);
  assert.equal(spec.env.CODEBUDDY_CONFIG_DIR, home);
  assert.equal(spec.env.CODEBUDDY_MODEL, "ds/deepseek-chat");
  assert.equal(spec.env.CODEBUDDY_SMALL_FAST_MODEL, "b/tiny");
  assert.equal(spec.env.CODEBUDDY_CODE_SUBAGENT_MODEL, "c/helper");
  assert.deepEqual(spec.args, ["--model", "ds/deepseek-chat"]);
  const config = JSON.parse(readFileSync(modelsPath, "utf8")) as {
    models: Array<{ id: string; name: string; vendor: string; apiKey: string; url: string; supportsToolCall: boolean; supportsImages: boolean; supportsReasoning: boolean; relatedModels?: { lite?: string }; reasoning: { supportedEfforts: string[]; canDisableThinking: boolean; defaultEffort?: string }; maxInputTokens?: number; maxOutputTokens?: number; contextWindow?: unknown }>;
    availableModels: string[];
  };
  assert.deepEqual(config.availableModels, ["ds/deepseek-chat", "b/tiny", "c/helper"]);
  const main = config.models[0]!;
  assert.equal(main.id, "ds/deepseek-chat");
  assert.equal(main.name, "ds/deepseek-chat");
  assert.equal(main.vendor, "easyswitch");
  assert.equal(main.apiKey, token);
  assert.equal(main.url, "http://127.0.0.1:18765/v1/chat/completions");
  assert.equal(main.supportsToolCall, true);
  assert.equal(main.supportsImages, false);
  assert.equal(main.supportsReasoning, true);
  assert.deepEqual(main.reasoning.supportedEfforts, ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(main.reasoning.canDisableThinking, false);
  assert.equal(main.reasoning.defaultEffort, undefined);
  assert.equal(main.relatedModels?.lite, "b/tiny");
  assert.equal(main.maxInputTokens, undefined);
  assert.equal(main.maxOutputTokens, undefined);
  assert.equal(main.contextWindow, undefined);
  assert.deepEqual(config.models.map(model => model.id), ["ds/deepseek-chat", "b/tiny", "c/helper"]);
  assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).model, "ds/deepseek-chat");
  assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).variantModels.lite, "b/tiny");
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".codebuddy"), false);
  assert.equal(dumped.includes(".workbuddy"), false);
  const plain = LAUNCHERS.codebuddy!.interactive!({ ...input, tiers: {} });
  assert.equal(plain.env.CODEBUDDY_SMALL_FAST_MODEL, undefined);
  assert.equal(plain.env.CODEBUDDY_CODE_SUBAGENT_MODEL, undefined);
  assert.ok(plain.unset?.includes("CODEBUDDY_SMALL_FAST_MODEL"));
  assert.ok(plain.unset?.includes("CODEBUDDY_CODE_SUBAGENT_MODEL"));
  assert.ok(plain.unset?.includes("CODEBUDDY_API_KEY"));
  assert.ok(!plain.unset?.includes("CODEBUDDY_MODEL"));
  const headless = LAUNCHERS.codebuddy!.headless!({ ...input, task: "ping", effort: "high", tiers: { small: "b/tiny" } });
  assert.deepEqual(headless.args, ["--model", "ds/deepseek-chat", "-p", "ping"]);
  const picked = JSON.parse(headless.files![modelsPath]!) as { models: Array<{ id: string; reasoning: { defaultEffort?: string }; relatedModels?: { lite?: string } }> };
  assert.equal(picked.models[0]!.reasoning.defaultEffort, "high");
  assert.equal(picked.models[0]!.relatedModels?.lite, "b/tiny");
  assert.equal(picked.models[1]!.id, "b/tiny");
  assert.equal(picked.models[1]!.reasoning.defaultEffort, undefined);
  assert.equal(hasLauncher("codebuddy")?.verified, false);
  assert.equal(hasLauncher("codebuddy")?.headless, true);
  assert.deepEqual(hasLauncher("codebuddy")?.efforts, ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(hasLauncher("codebuddy")?.tiers.map(tier => tier.id), ["small", "subagent"]);
});

test("an OpenClaw launch writes openclaw.json only under its private state directory", () => {
  const dir = newSessionDir();
  const token = "es-session-openclaw-secret";
  const input = { bin: "/bin/openclaw", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.openclaw!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "openclaw-home");
  const state = join(home, "state");
  const configPath = join(home, "openclaw.json");
  assert.equal(spec.env.OPENCLAW_STATE_DIR, state);
  assert.equal(spec.env.OPENCLAW_CONFIG_PATH, configPath);
  assert.deepEqual(spec.unset, ["OPENCLAW_PROFILE"]);
  assert.deepEqual(spec.args, ["tui", "--local"]);
  const config = JSON.parse(readFileSync(configPath, "utf8")) as {
    models: { providers: { easyswitch: { baseUrl: string; apiKey: string; api: string; models: Array<{ id: string; name: string; input: string[]; reasoning: boolean; contextWindow?: number }> } } };
    agents: { defaults: { model: string; models: Record<string, unknown> } };
  };
  const provider = config.models.providers.easyswitch;
  assert.equal(provider.baseUrl, "http://127.0.0.1:18765/v1");
  assert.equal(provider.apiKey, token);
  assert.equal(provider.api, "openai-completions");
  assert.equal(provider.models[0]!.id, "ds/deepseek-chat");
  assert.equal(provider.models[0]!.name, "ds/deepseek-chat");
  assert.deepEqual(provider.models[0]!.input, ["text"]);
  assert.equal(provider.models[0]!.reasoning, true);
  assert.equal(provider.models[0]!.contextWindow, undefined);
  assert.equal(config.agents.defaults.model, "easyswitch/ds/deepseek-chat");
  assert.deepEqual(config.agents.defaults.models["easyswitch/ds/deepseek-chat"], {});
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".openclaw"), false);
  const thinking = LAUNCHERS.openclaw!.interactive!({ ...input, effort: "high" });
  assert.deepEqual(thinking.args, ["tui", "--local", "--thinking", "high"]);
  const headless = LAUNCHERS.openclaw!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["agent", "exec", "--config", configPath, "--model", "easyswitch/ds/deepseek-chat", "--thinking", "high", "ping"]);
  assert.equal(hasLauncher("openclaw")?.verified, false);
  assert.equal(hasLauncher("openclaw")?.headless, true);
  assert.deepEqual(hasLauncher("openclaw")?.efforts, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
});

test("a Trae Agent launch writes trae_config.yaml only under its private directory", () => {
  const dir = newSessionDir();
  const token = "es-session-trae-secret";
  const input = { bin: "/bin/trae-cli", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS["trae-agent"]!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "trae-home");
  const configPath = join(home, "trae_config.yaml");
  const trajectory = join(home, "trajectory.json");
  assert.deepEqual(spec.args, ["interactive", "--config-file", configPath, "--trajectory-file", trajectory]);
  assert.deepEqual(spec.unset, ["OPENAI_API_KEY", "OPENAI_BASE_URL", "TRAE_CONFIG_FILE"]);
  assert.deepEqual(spec.env, {});
  const yaml = readFileSync(configPath, "utf8");
  assert.match(yaml, /api_key: "es-session-trae-secret"/);
  assert.match(yaml, /provider: openai/);
  assert.match(yaml, /base_url: "http:\/\/127\.0\.0\.1:18765\/v1"/);
  assert.match(yaml, /model: "ds\/deepseek-chat"/);
  assert.match(yaml, /enable_lakeview: false/);
  assert.equal(yaml.includes("max_tokens"), false);
  assert.equal(yaml.includes("context"), false);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes("trae_config.yaml") && dumped.includes(home), true);
  assert.equal(dumped.includes(".trae"), false);
  const headless = LAUNCHERS["trae-agent"]!.headless!({ ...input, task: "ping" });
  assert.deepEqual(headless.args, ["run", "ping", "--config-file", configPath, "--trajectory-file", trajectory, "--console-type", "simple"]);
  assert.equal(hasLauncher("trae-agent")?.verified, false);
  assert.equal(hasLauncher("trae-agent")?.headless, true);
  assert.equal(hasLauncher("trae-agent")?.anyEffort, true);
  assert.equal(hasLauncher("trae"), undefined);
});

test("an AtomCode launch writes config.toml only under its private home", () => {
  const dir = newSessionDir();
  const token = "es-session-atomcode-secret";
  const input = { bin: "/bin/atomcode", port: 18765, model: "ds/deepseek-chat", token, sessionDir: dir };
  const spec = LAUNCHERS.atomcode!.interactive!(input);
  materialize(spec, dir);
  const home = join(dir, "atomcode-home");
  const configPath = join(home, "config.toml");
  assert.equal(spec.env.ATOMCODE_HOME, home);
  assert.deepEqual(spec.unset, ["ATOMCODE_SEED_CONFIG"]);
  assert.deepEqual(spec.args, ["--config", configPath]);
  const toml = readFileSync(configPath, "utf8");
  assert.match(toml, /default_model = "easyswitch\/ds\/deepseek-chat"/);
  assert.match(toml, /provider = "openai-compatible"/);
  assert.match(toml, /base_url = "http:\/\/127\.0\.0\.1:18765\/v1"/);
  assert.match(toml, /api_key = "es-session-atomcode-secret"/);
  assert.match(toml, /\[models\."easyswitch\/ds\/deepseek-chat"\]/);
  assert.match(toml, /model = "ds\/deepseek-chat"/);
  assert.match(toml, /context_window = 128000/);
  assert.match(toml, /supports_vision = false/);
  assert.match(toml, /reasoning_effort_levels = \["low", "medium", "high", "xhigh", "max"\]/);
  assert.equal(toml.includes("reasoning_effort ="), false);
  assert.equal(toml.includes("max_tokens"), false);
  const dumped = JSON.stringify({ ...spec, files: undefined });
  assert.equal(dumped.includes(token), false, "the token stays out of the command and environment");
  assert.equal(dumped.includes(".atomcode"), false);
  const headless = LAUNCHERS.atomcode!.headless!({ ...input, task: "ping", effort: "high" });
  assert.deepEqual(headless.args, ["--config", configPath, "-p", "ping", "--ephemeral"]);
  assert.match(headless.files![configPath]!, /reasoning_effort = "high"/);
  assert.equal(hasLauncher("atomcode")?.verified, false);
  assert.equal(hasLauncher("atomcode")?.headless, true);
  assert.deepEqual(hasLauncher("atomcode")?.efforts, ["low", "medium", "high", "xhigh", "max"]);
});

test("the real DeepSeek Harness, handed a task headlessly, answers through the gateway", async t => {
  if (!existsSync(DSH)) { t.skip("DeepSeek Harness not installed"); return; }
  const before = relay.requests.length;
  const result = await runHeadless("dsh", { bin: DSH, port, model: `${providerId}/mock-coder`, task: "Reply with exactly the word: pong" }, { timeoutMs: 90_000 });
  assert.equal(result.timedOut, false);
  assert.match(result.output, /Hello from the mock relay|pong/i);
  assert.ok(relay.requests.length > before, "the request went through the gateway to the provider");
});

test("the task endpoint refuses without a task, and never touches an agent that is not installed", async () => {
  const H = { "content-type": "application/json", "x-easyswitch": "1" };
  const empty = await fetch(`http://127.0.0.1:${port}/api/tasks`, { method: "POST", headers: H, body: JSON.stringify({ agent: "dsh", task: "  " }) });
  assert.equal(empty.status, 400);
  const missing = await fetch(`http://127.0.0.1:${port}/api/tasks`, { method: "POST", headers: H, body: JSON.stringify({ agent: "aider", task: "x", model: `${providerId}/mock-coder` }) });
  assert.equal(missing.status, 409, "aider is not installed here");
  const unknown = await fetch(`http://127.0.0.1:${port}/api/bindings/not-an-agent`, { method: "PUT", headers: H, body: JSON.stringify({ providerId, model: "mock-coder" }) });
  assert.equal(unknown.status, 404);
});

test("a task handed over from the console is recorded, runs in the background and ends with its answer", async t => {
  if (!existsSync(DSH)) { t.skip("DeepSeek Harness not installed"); return; }
  const H = { "content-type": "application/json", "x-easyswitch": "1" };
  const started = await fetch(`http://127.0.0.1:${port}/api/tasks`, { method: "POST", headers: H, body: JSON.stringify({ agent: "dsh", task: "Reply with exactly the word: pong", model: `${providerId}/mock-coder` }) });
  assert.equal(started.status, 202);
  const { task } = (await started.json()) as { task: { id: string; status: string; from: string } };
  assert.equal(task.status, "running");
  assert.equal(task.from, "console");
  let final: { status: string; output?: string } | undefined;
  for (let i = 0; i < 120 && !final; i++) {
    const list = (await (await fetch(`http://127.0.0.1:${port}/api/tasks`)).json()) as { tasks: Array<{ id: string; status: string; output?: string }> };
    const mine = list.tasks.find(x => x.id === task.id);
    if (mine && mine.status !== "running") final = mine;
    else await new Promise(r => setTimeout(r, 500));
  }
  assert.equal(final?.status, "done");
  assert.match(final?.output ?? "", /Hello from the mock relay|pong/i);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/tasks/${task.id}/stop`, { method: "POST", headers: H })).status, 404, "a finished task cannot be stopped");
});

test("the real Hermes, handed a task headlessly with a private HERMES_HOME, answers through the gateway", async t => {
  const hermes = process.env.HOME + "/.local/bin/hermes";
  if (!existsSync(hermes)) { t.skip("Hermes not installed"); return; }
  const before = relay.requests.length;
  const result = await runHeadless("hermes", { bin: hermes, port, model: `${providerId}/mock-coder`, task: "Reply with exactly the word: pong", stateDir: join(tmpdir(), "easyswitch-test-state") }, { timeoutMs: 120_000, attachMcp: false });
  assert.ok(relay.requests.length > before, `the request went through the gateway: ${result.output.slice(0, 300)}`);
  assert.match(result.output, /Hello from the mock relay|pong/i);
});

test("a reasoning level becomes each agent's own flag, and nothing when none is asked for", () => {
  const input = { bin: "/bin/x", port: 1, model: "p/m", token: "t", sessionDir: "/tmp/s", task: "do" };
  const args = (id: string, effort?: string) => LAUNCHERS[id]!.headless!({ ...input, ...(effort ? { effort } : {}) }).args;
  assert.ok(args("claude", "xhigh").join(" ").includes("--effort xhigh"));
  assert.ok(args("codex", "high").join(" ").includes('model_reasoning_effort="high"'));
  assert.ok(args("hermes", "low").join(" ").includes("--reasoning low"));
  for (const id of ["claude", "codex", "hermes"]) assert.ok(!args(id).join(" ").match(/effort|--reasoning/), `${id}: no flag unless asked`);
});

test("an agent's extra models become its own per-launch settings: sub-agents, small tasks", () => {
  const input = { bin: "/bin/x", port: 7, model: "a/main", token: "es-session-t", sessionDir: "/tmp/s", task: "do", tiers: { small: "b/tiny", subagent: "c/helper" } };
  const claude = LAUNCHERS.claude!.headless!(input);
  assert.match(claude.env.ANTHROPIC_DEFAULT_HAIKU_MODEL!, /b--tiny/, "titles and summaries run on the small model");
  assert.match(claude.env.ANTHROPIC_SMALL_FAST_MODEL!, /b--tiny/);
  assert.match(claude.env.CLAUDE_CODE_SUBAGENT_MODEL!, /c--helper/);
  assert.match(claude.env.ANTHROPIC_MODEL!, /a--main/, "the main model is untouched");
  const plain = LAUNCHERS.claude!.headless!({ ...input, tiers: {} });
  assert.equal(plain.env.CLAUDE_CODE_SUBAGENT_MODEL, undefined, "no tier, no variable: it follows the main model");
  assert.ok(LAUNCHERS.codex!.headless!(input).args.join(" ").includes('agents.default_subagent_model="c/helper"'));
  const oc = JSON.parse(LAUNCHERS.opencode!.headless!(input).env.OPENCODE_CONFIG_CONTENT!) as { small_model: string; provider: { easyswitch: { models: Record<string, unknown> } } };
  assert.equal(oc.small_model, "easyswitch/b/tiny");
  assert.ok(oc.provider.easyswitch.models["b/tiny"], "the small model is also declared as a provider model");
});

test("effort and extra models are saved on the agent, survive a model change, and are checked", async () => {
  const H = { "content-type": "application/json", "x-easyswitch": "1" };
  const api = (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: H, ...(b ? { body: JSON.stringify(b) } : {}) });
  await api("PUT", "/api/bindings/claude", { providerId, model: "mock-coder" });
  assert.equal((await api("PUT", "/api/bindings/claude/effort", { effort: "high" })).status, 400, "a model with no levels has nothing to set");
  assert.equal((await api("PUT", `/api/providers/${providerId}/model-efforts`, { model: "mock-coder", levels: ["low", "medium", "high"] })).status, 200, "the user says which levels it has");
  assert.equal((await api("PUT", "/api/bindings/claude/effort", { effort: "turbo" })).status, 400, "only levels the model and the agent both have");
  assert.equal((await api("PUT", "/api/bindings/claude/effort", { effort: "max" })).status, 400, "the agent has max, this model does not");
  assert.equal((await api("PUT", "/api/bindings/claude/effort", { effort: "high" })).status, 200);
  assert.equal((await api("PUT", "/api/bindings/claude/tiers/subagent", { providerId, model: "mock-coder" })).status, 200);
  assert.equal((await api("PUT", "/api/bindings/claude/tiers/nonsense", { providerId, model: "mock-coder" })).status, 404);
  assert.equal((await api("PUT", "/api/bindings/claude/tiers/small", { providerId, model: "no-such-model" })).status, 400);
  await api("PUT", "/api/bindings/claude", { providerId, model: "mock-coder" });
  const b = (await (await api("GET", "/api/state")).json()) as { prefs: Record<string, { effort?: string; tiers?: Record<string, string> }> };
  assert.equal(b.prefs.claude?.effort, "high", "changing the main model keeps the level");
  assert.equal(b.prefs.claude?.tiers?.subagent, `${providerId}/mock-coder`);
  const cmd = (await (await api("POST", "/api/agents/claude/command", {})).json()) as { args: string[]; env: Record<string, string> };
  assert.ok(cmd.args.join(" ").includes("--effort high"), "the saved level is used when launching");
  assert.ok(cmd.env.CLAUDE_CODE_SUBAGENT_MODEL, "and so is the saved sub-agent model");
  assert.equal((await api("DELETE", "/api/bindings/claude/tiers/subagent")).status, 200);
});

test("an agent's other models do not need a main model: only a sub-agent model can be set while the main one stays native", async () => {
  const H = { "content-type": "application/json", "x-easyswitch": "1" };
  const api = (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: H, ...(b ? { body: JSON.stringify(b) } : {}) });
  await api("DELETE", "/api/bindings/codex");
  assert.equal((await api("PUT", "/api/bindings/codex/tiers/subagent", { providerId, model: "mock-coder" })).status, 200, "no main model chosen, still allowed");
  const state = (await (await api("GET", "/api/state")).json()) as { prefs: Record<string, { tiers?: Record<string, string> }>; bindings: Record<string, unknown> };
  assert.ok(!state.bindings.codex, "the main model stays native");
  assert.equal(state.prefs.codex?.tiers?.subagent, `${providerId}/mock-coder`);
  await api("DELETE", "/api/bindings/codex/tiers/subagent");
});

test("Hermes and Aider take a small-task model of their own", () => {
  const input = { bin: "/bin/x", port: 7, model: "a/main", token: "t", sessionDir: "/tmp/hs", stateDir: "/tmp/hs-state", task: "do", tiers: { small: "b/tiny", vision: "c/eyes" } };
  const files = LAUNCHERS.hermes!.headless!(input).files!;
  const yaml = Object.values(files)[0]!;
  assert.match(yaml, /auxiliary:\n  compression:\n    provider: custom:easyswitch\n    model: "b\/tiny"/);
  assert.match(yaml, /  vision:\n    provider: custom:easyswitch\n    model: "c\/eyes"/);
  assert.match(yaml, /"b\/tiny": \{\}/, "the small model is declared on the private provider too");
  assert.ok(LAUNCHERS.aider!.headless!(input).args.join(" ").includes("--weak-model openai/b/tiny"));
  assert.ok(!LAUNCHERS.aider!.headless!({ ...input, tiers: {} }).args.join(" ").includes("--weak-model"));
});
