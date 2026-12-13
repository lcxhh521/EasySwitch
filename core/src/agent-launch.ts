import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { sessionToken } from "./gateway-chat.ts";
import { flatModelId } from "./flat-id.ts";
import { claudeArgs, claudeEnv, codexArgs, type McpAttach } from "./launch.ts";
import { mcpEndpoint } from "./mcp.ts";
import type { SavedMcp } from "./types.ts";
import { knownEfforts } from "./efforts.ts";

const run = promisify(execFile);

/**
 * How to start each agent on the EasySwitch gateway, for one launch only:
 * environment variables, command-line flags, or a throwaway config directory
 * that is removed afterwards. Nothing in the agent's own config is written.
 * Every agent has an interactive form (a Terminal window) and, where the agent
 * has one, a headless form that takes a task and returns its answer — the
 * second is what lets EasySwitch hand work to an agent, not just open it.
 *
 * `verified` says whether the form was run against the real program here;
 * the rest follow the vendors' documented overrides and say so in the console.
 */

export interface LaunchInput {
  /** The agent's executable. */
  bin: string;
  /** EasySwitch's own data directory, for agents that keep a private home between runs. */
  stateDir?: string;
  /** Gateway port on 127.0.0.1. */
  port: number;
  /** `<provider>/<model>` as the gateway names it. */
  model: string;
  /** Per-launch gateway token (carries the agent id). */
  token: string;
  /** A fresh directory for this launch; deleted when it ends. */
  sessionDir: string;
  /** Present for the headless form. */
  task?: string;
  /** Claude Code: what it is told about the levels of our models (see claudeCapabilities). */
  claudeCaps?: string;
  /** Claude Code: keep the user's own Claude login so Claude's own models stay available next to ours. */
  keepLogin?: boolean;
  /** Extra models for this launch, by the launcher's tier ids (`<provider>/<model>`). */
  tiers?: Record<string, string>;
  /** Codex only: the merged model catalog to hand it (see catalog.ts). */
  catalog?: string;
  /** Reasoning level for this launch, one of the launcher's `efforts`. */
  effort?: string;
  /** The EasySwitch MCP server to attach for this launch, so this agent can call the others. */
  mcp?: McpAttach;
  /** Saved MCP servers for this launch only. No headers or tokens. */
  extraMcp?: SavedMcp[];
}

export interface LaunchSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Variables that would override what we pass and must be cleared. */
  unset?: string[];
  /** Files to write under sessionDir before starting (relative path → content). */
  files?: Record<string, string>;
}

export interface AgentLauncher {
  verified: boolean;
  /** Other models this agent can run next to its main one, in the user's words. */
  tiers?: Array<{ id: string; label: string; hint: string }>;
  /** The reasoning levels this agent can be started with, in its own words. Empty or absent: it has no such setting. */
  efforts?: string[];
  interactive?: (i: LaunchInput) => LaunchSpec;
  headless?: (i: LaunchInput) => LaunchSpec;
}

const gateway = (i: LaunchInput) => `http://127.0.0.1:${i.port}`;
const openaiEnv = (i: LaunchInput): Record<string, string> => ({ OPENAI_BASE_URL: `${gateway(i)}/v1`, OPENAI_API_KEY: i.token, OPENAI_MODEL: i.model });

/** A YAML-safe quoted string (JSON strings are valid YAML). */
const q = (s: string) => JSON.stringify(s);

/** dsh: a patch overlay adds the gateway as a provider and makes it the default for this launch. */
function dshPatch(i: LaunchInput): string {
  return [
    "- id: llm-pi-ai",
    "  config:",
    "    providers:",
    "      easyswitch:",
    "        displayName: EasySwitch",
    "        api: openai-responses",
    `        baseURL: ${q(`${gateway(i)}/v1`)}`,
    "        headers:",
    `          Authorization: ${q(`Bearer ${i.token}`)}`,
    "        models:",
    `          - id: ${q(i.model)}`,
    `            name: ${q(i.model.slice(i.model.indexOf("/") + 1))}`,
    "            input: [text]",
    "- id: agent-default-model",
    "  config:",
    "    provider: easyswitch",
    `    model: ${q(i.model)}`,
    "",
  ].join("\n");
}

export const LAUNCHERS: Record<string, AgentLauncher> = {
  // The two built-in agents. Headless forms run with the harness' own read-only defaults.
  codex: {
    verified: true,
    efforts: ["minimal", "low", "medium", "high", "xhigh"],
    tiers: [{ id: "subagent", label: "子 agent", hint: "它派出去的子 agent 用这个模型" }],
    interactive: i => ({ command: i.bin, args: [...codexArgs(i.port, i.model, i.catalog, i.mcp, i.extraMcp), ...codexExtras(i)], env: {} }),
    headless: i => ({ command: i.bin, args: ["exec", "--skip-git-repo-check", ...codexArgs(i.port, i.model, i.catalog, i.mcp, i.extraMcp), ...codexExtras(i), i.task ?? ""], env: { OPENAI_API_KEY: "" } }),
  },
  claude: {
    verified: true,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    tiers: [
      { id: "small", label: "后台小任务", hint: "标题、摘要这类轻量请求用这个模型" },
      { id: "subagent", label: "子 agent", hint: "它派出去的子 agent 用这个模型" },
    ],
    interactive: i => {
      const env = claudeEnv(i.port, i.model || undefined, i.token, i.tiers, i.keepLogin, i.claudeCaps);
      return { command: i.bin, args: [...(i.effort ? ["--effort", i.effort] : []), ...claudeArgs(env, i.mcp, i.extraMcp)], env };
    },
    headless: i => {
      const env = claudeEnv(i.port, i.model, i.token, i.tiers, false, i.claudeCaps);
      return { command: i.bin, args: ["-p", i.task ?? "", ...(i.effort ? ["--effort", i.effort] : []), ...claudeArgs(env, i.mcp, i.extraMcp)], env, unset: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"] };
    },
  },

  // Run here against the real programs.
  dsh: {
    verified: true,
    headless: i => ({ command: i.bin, args: ["headless", "--patch", join(i.sessionDir, "patch.yml"), i.task ?? ""], env: { DSH_HOME: join(i.sessionDir, "dsh-home") }, files: { "patch.yml": dshPatch(i) } }),
  },

  // Hermes: a private HERMES_HOME holds a one-provider config, so ~/.hermes is never read or written.
  // Its home is kept between runs (it installs its runtime into it, which takes a minute); only the config is rewritten each launch.
  hermes: {
    verified: true,
    tiers: [
      { id: "small", label: "后台小任务", hint: "压缩对话、起标题、网页摘要、审批这类辅助调用用这个模型" },
      { id: "vision", label: "看图", hint: "识别图片用这个模型" },
    ],
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
    interactive: i => ({ command: i.bin, args: i.effort ? ["chat", "--reasoning", i.effort] : [], env: { HERMES_HOME: hermesHome(i) }, files: hermesFiles(i) }),
    headless: i => ({ command: i.bin, args: ["chat", "-Q", ...(i.effort ? ["--reasoning", i.effort] : []), "-q", i.task ?? ""], env: { HERMES_HOME: hermesHome(i) }, files: hermesFiles(i) }),
  },

  // Documented overrides, not yet run against the real programs.
  "gemini-cli": {
    verified: false,
    interactive: i => ({ command: i.bin, args: [], env: geminiEnv(i) }),
    headless: i => ({ command: i.bin, args: ["-p", i.task ?? ""], env: geminiEnv(i) }),
  },
  "qwen-code": {
    verified: false,
    interactive: i => ({ command: i.bin, args: [], env: openaiEnv(i) }),
    headless: i => ({ command: i.bin, args: ["-p", i.task ?? ""], env: openaiEnv(i) }),
  },
  opencode: {
    verified: false,
    tiers: [{ id: "small", label: "小任务", hint: "标题、摘要这类轻量请求用这个模型" }],
    interactive: i => ({ command: i.bin, args: ["--model", `easyswitch/${i.model}`], env: { OPENCODE_CONFIG_CONTENT: opencodeConfig(i) } }),
    headless: i => ({ command: i.bin, args: ["run", "--model", `easyswitch/${i.model}`, i.task ?? ""], env: { OPENCODE_CONFIG_CONTENT: opencodeConfig(i) } }),
  },
  aider: {
    verified: false,
    tiers: [{ id: "small", label: "小任务", hint: "提交说明、对话摘要这类用 Aider 的「弱模型」" }],
    interactive: i => ({ command: i.bin, args: ["--openai-api-base", `${gateway(i)}/v1`, "--openai-api-key", i.token, "--model", `openai/${i.model}`, ...(i.tiers?.small ? ["--weak-model", `openai/${i.tiers.small}`] : [])], env: {} }),
    headless: i => ({ command: i.bin, args: ["--openai-api-base", `${gateway(i)}/v1`, "--openai-api-key", i.token, "--model", `openai/${i.model}`, ...(i.tiers?.small ? ["--weak-model", `openai/${i.tiers.small}`] : []), "--message", i.task ?? "", "--yes-always", "--no-auto-commits"], env: {} }),
  },
  "copilot-cli": {
    verified: false,
    interactive: i => ({ command: i.bin, args: [], env: copilotEnv(i) }),
    headless: i => ({ command: i.bin, args: ["-p", i.task ?? ""], env: copilotEnv(i) }),
  },

  // Pi: PI_CODING_AGENT_DIR replaces ~/.pi/agent for this launch only.
  // models.json holds the gateway; settings.json only names the provider and model. Not yet run against the real program.
  pi: {
    verified: false,
    efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    interactive: i => piSpec(i, false),
    headless: i => piSpec(i, true),
  },

  // Kimi Code: KIMI_CODE_HOME replaces ~/.kimi-code for this launch only.
  // The key is written in config.toml; shell KIMI_API_KEY is not read. Not yet run against the real program.
  "kimi-cli": {
    verified: false,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    interactive: i => kimiSpec(i, false),
    headless: i => kimiSpec(i, true),
  },

  // Oh My Pi: PI_CODING_AGENT_DIR replaces ~/.omp/agent for this launch only.
  // The key is a literal in models.yml. A same-named environment variable would steal it, so none is set.
  // Not yet run against the real program. A project <cwd>/.omp can still be read.
  omp: {
    verified: false,
    efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    tiers: [{ id: "small", label: "小任务", hint: "标题和轻量后台请求用这个模型" }],
    interactive: i => ompSpec(i, false),
    headless: i => ompSpec(i, true),
  },

  // Droid: FACTORY_HOME_OVERRIDE replaces the home that holds .factory for this launch only.
  // The key is a literal in settings.json. Exec ignores -r for custom models, so effort stays in the file.
  // Not yet run against the real program. A project <cwd>/.factory can still be merged.
  droid: {
    verified: false,
    efforts: ["off", "low", "medium", "high"],
    interactive: i => droidSpec(i, false),
    headless: i => droidSpec(i, true),
  },

  // Cline: CLINE_DIR replaces ~/.cline for this launch only.
  // The key is a literal in providers.json. Cline's built-in compatible list is only gpt-4o,
  // so models.json names the gateway model. Not yet run against the real program.
  // A project .cline can still be read.
  cline: {
    verified: false,
    efforts: ["none", "low", "medium", "high", "xhigh"],
    interactive: i => clineSpec(i, false),
    headless: i => clineSpec(i, true),
  },

  // Goose: GOOSE_PATH_ROOT must be absolute. It replaces the config, data and state roots for this launch only.
  // The key is a Bearer header in the custom provider file. Goose does not read a key from config.yaml.
  // Not yet run against the real program. A project .goosehints can still be read.
  goose: {
    verified: false,
    interactive: i => gooseSpec(i, false),
    headless: i => gooseSpec(i, true),
  },

  // Crush: CRUSH_GLOBAL_CONFIG and CRUSH_GLOBAL_DATA are directories. Crush reads the data file after crush.json.
  // CRUSH_CLEAN skips project and system config without --clean, which would replace these paths.
  // The key is a literal in both crush.json files. Not yet run against the real program.
  crush: {
    verified: false,
    efforts: ["low", "medium", "high"],
    tiers: [{ id: "small", label: "小任务", hint: "轻量请求用 Crush 的 small 模型" }],
    interactive: i => crushSpec(i, false),
    headless: i => crushSpec(i, true),
  },

  // Grok Build: GROK_HOME replaces ~/.grok for this launch only.
  // The key is a literal in config.toml. Campaigns are off so a remote launch cannot replace models.default.
  // Unknown models stay on Chat Completions. Not yet run against the real program.
  // A project .grok/config.toml can still contribute MCP servers, plugins, and permissions.
  "grok-build": {
    verified: false,
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    interactive: i => grokSpec(i, false),
    headless: i => grokSpec(i, true),
  },

  // MiniMax Code: MINIMAX_DATA_DIR replaces ~/.minimax for this launch only.
  // The key stays in config.yaml. A model key flattens every slash so the ref has exactly one.
  // The root command has no model flag; headless uses mcode exec. Not yet run against the real program.
  "minimax-code": {
    verified: false,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    tiers: [{ id: "small", label: "小任务", hint: "轻量请求用 MiniMax Code 的 defaultLightModel" }],
    interactive: i => minimaxSpec(i, false),
    headless: i => minimaxSpec(i, true),
  },

  // Qoder CLI: QODER_CONFIG_DIR replaces ~/.qoder for this launch only.
  // The key stays in settings.json. --settings is the highest layer, so a project
  // .qoder/settings.json cannot replace the model. Not yet run against the real program.
  // The China build (QODERCN_CONFIG_DIR) is opened as-is and is not written here.
  "qoder-cli": {
    verified: false,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    interactive: i => qoderSpec(i, false),
    headless: i => qoderSpec(i, true),
  },

  // CodeBuddy Code reads models.json from WORKBUDDY_CONFIG_DIR, then
  // CODEBUDDY_CONFIG_DIR, then ~/.codebuddy. Both variables name one private
  // directory, so this launch does not read or write ~/.codebuddy or ~/.workbuddy.
  // settings.json is the one in CODEBUDDY_CONFIG_DIR. The key stays in models.json.
  // A project .codebuddy/models.json can still replace the same id.
  // Not yet run against the real program.
  codebuddy: {
    verified: false,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    tiers: [
      { id: "small", label: "小任务", hint: "标题、摘要这类轻量请求用 CodeBuddy 的 lite 模型" },
      { id: "subagent", label: "子 agent", hint: "内置子代理用这个模型" },
    ],
    interactive: i => codebuddySpec(i, false),
    headless: i => codebuddySpec(i, true),
  },

  // OpenClaw reads OPENCLAW_CONFIG_PATH before ~/.openclaw, and
  // OPENCLAW_STATE_DIR before its state folder. Both name one private
  // directory, so this launch does not read or write ~/.openclaw.
  // agent exec still loads the ordinary config unless --config pins it.
  // tui --local stays on that private state and does not attach to a Gateway.
  // The key stays in openclaw.json. Not yet run against the real program.
  openclaw: {
    verified: false,
    efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    interactive: i => openclawSpec(i, false),
    headless: i => openclawSpec(i, true),
  },

  // Trae Agent reads --config-file before ./trae_config.yaml. The file is private,
  // so this launch does not read or write a project config. provider openai is the
  // OpenAI-compatible client; OPENAI_API_KEY and OPENAI_BASE_URL override that file.
  // Lakeview is off because it needs a second model. Temperature and retries are
  // fields the parser requires; they are the upstream example, not a guessed window.
  // Not yet run against the real program.
  "trae-agent": {
    verified: false,
    interactive: i => traeSpec(i, false),
    headless: i => traeSpec(i, true),
  },

  // AtomCode reads ATOMCODE_HOME before ~/.atomcode, and --config names the file.
  // Both point at one private directory, so this launch does not read or write ~/.atomcode.
  // The account holds the protocol, address and key; the model table holds the id.
  // A missing context window is rejected as 0, so the file uses AtomCode's own 128000 stand-in.
  // Not yet run against the real program.
  atomcode: {
    verified: false,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    interactive: i => atomcodeSpec(i, false),
    headless: i => atomcodeSpec(i, true),
  },
};

/** Codex: reasoning level and the model its sub-agents use, as per-launch -c overrides. */
function codexExtras(i: LaunchInput): string[] {
  return [
    ...(i.effort ? ["-c", `model_reasoning_effort=${JSON.stringify(i.effort)}`] : []),
    ...(i.tiers?.subagent ? ["-c", `agents.default_subagent_model=${JSON.stringify(i.tiers.subagent)}`] : []),
  ];
}

const hermesHome = (i: LaunchInput) => join(i.stateDir ?? i.sessionDir, "hermes-home");

function hermesFiles(i: LaunchInput): Record<string, string> {
  return {
    [join(hermesHome(i), "config.yaml")]: [
      "model:",
      `  default: ${q(i.model)}`,
      "  provider: custom:easyswitch",
      `  base_url: ${q(`${gateway(i)}/v1`)}`,
      "custom_providers:",
      "  - name: easyswitch",
      `    base_url: ${q(`${gateway(i)}/v1`)}`,
      // The gateway reads only the agent id from this, so one fixed value keeps the file stable between runs.
      `    api_key: ${q("es-session-hermes-private")}`,
      "    api_mode: chat_completions",
      "    discover_models: false",
      "    models:",
      ...[...new Set([i.model, ...Object.values(i.tiers ?? {})])].map(m => `      ${q(m)}: {}`),
      // Hermes runs these side jobs on models of their own; each is pointed at the same private provider.
      ...(i.tiers && Object.keys(i.tiers).length ? ["auxiliary:"] : []),
      ...[
        ...(i.tiers?.small ? ["compression", "title_generation", "web_extract", "skills_hub", "approval", "mcp"].map(k => [k, i.tiers!.small!] as const) : []),
        ...(i.tiers?.vision ? [["vision", i.tiers.vision] as const] : []),
      ].flatMap(([k, m]) => [`  ${k}:`, "    provider: custom:easyswitch", `    model: ${q(m)}`]),
      "",
    ].join("\n"),
  };
}

function geminiEnv(i: LaunchInput): Record<string, string> {
  return { GOOGLE_GEMINI_BASE_URL: gateway(i), GEMINI_API_KEY: i.token, GEMINI_MODEL: i.model };
}

function copilotEnv(i: LaunchInput): Record<string, string> {
  return { COPILOT_PROVIDER_BASE_URL: `${gateway(i)}/v1`, COPILOT_PROVIDER_TYPE: "openai", COPILOT_PROVIDER_API_KEY: i.token, COPILOT_MODEL: i.model };
}

const piDir = (i: LaunchInput) => join(i.sessionDir, "pi-agent");

/** Pi reads models.json and settings.json from PI_CODING_AGENT_DIR. The key stays in models.json. */
function piSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const dir = piDir(i);
  return {
    command: i.bin,
    args: [
      "--provider", "easyswitch",
      "--model", i.model,
      ...(i.effort ? ["--thinking", i.effort] : []),
      ...(headless ? ["--no-session", "-p", i.task ?? ""] : []),
    ],
    env: { PI_CODING_AGENT_DIR: dir },
    files: {
      [join(dir, "models.json")]: JSON.stringify({
        providers: {
          easyswitch: {
            baseUrl: `${gateway(i)}/v1`,
            api: "openai-completions",
            apiKey: i.token,
            // The gateway accepts Chat reasoning_effort. Pi only sends it when the compat says so.
            compat: { thinkingFormat: "openai", supportsReasoningEffort: true },
            models: [{
              id: i.model,
              reasoning: true,
              thinkingLevelMap: { xhigh: "xhigh", max: "max" },
            }],
          },
        },
      }, null, 2),
      [join(dir, "settings.json")]: JSON.stringify({
        defaultProvider: "easyswitch",
        defaultModel: i.model,
      }, null, 2),
    },
  };
}

const kimiHome = (i: LaunchInput) => join(i.sessionDir, "kimi-home");

/** Quote a TOML basic string. */
function toml(value: string): string {
  return JSON.stringify(value);
}

/** Kimi Code reads $KIMI_CODE_HOME/config.toml. The key stays in that file. */
function kimiSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = kimiHome(i);
  const alias = "easyswitch";
  const lines = [
    `default_model = ${toml(alias)}`,
    "telemetry = false",
    "",
    "[providers.easyswitch]",
    'type = "openai"',
    `base_url = ${toml(`${gateway(i)}/v1`)}`,
    `api_key = ${toml(i.token)}`,
    "",
    `[models.${toml(alias)}]`,
    'provider = "easyswitch"',
    `model = ${toml(i.model)}`,
    // The docs default when the window is unknown. Do not invent a real context size.
    "max_context_size = 262144",
  ];
  if (i.effort) lines.push("", "[thinking]", "enabled = true", `effort = ${toml(i.effort)}`);
  lines.push("");
  return {
    command: i.bin,
    args: headless ? ["-p", i.task ?? ""] : [],
    env: { KIMI_CODE_HOME: home, KIMI_DISABLE_TELEMETRY: "1" },
    files: { [join(home, "config.toml")]: lines.join("\n") },
  };
}

const ompDir = (i: LaunchInput) => join(i.sessionDir, "omp-agent");

/** Quote a YAML double-quoted scalar. */
function yaml(value: string): string {
  return JSON.stringify(value);
}

/** Oh My Pi reads models.yml and config.yml from PI_CODING_AGENT_DIR. The key stays in models.yml. */
function ompSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const dir = ompDir(i);
  const selector = `easyswitch/${i.model}`;
  const models = [...new Set([i.model, ...(i.tiers?.small ? [i.tiers.small] : [])])];
  return {
    command: i.bin,
    args: [
      "--model", selector,
      ...(i.tiers?.small ? ["--smol", `easyswitch/${i.tiers.small}`] : []),
      ...(i.effort ? ["--thinking", i.effort] : []),
      ...(headless ? ["-p", i.task ?? ""] : []),
    ],
    env: { PI_CODING_AGENT_DIR: dir },
    files: {
      [join(dir, "models.yml")]: [
        "providers:",
        "  easyswitch:",
        `    baseUrl: ${yaml(`${gateway(i)}/v1`)}`,
        `    apiKey: ${yaml(i.token)}`,
        "    api: openai-completions",
        "    authHeader: true",
        "    models:",
        ...models.flatMap(model => [
          `      - id: ${yaml(model)}`,
          "        reasoning: true",
          "        compat:",
          "          thinkingFormat: openai",
          "          supportsReasoningEffort: true",
        ]),
        "",
      ].join("\n"),
      [join(dir, "config.yml")]: [
        "modelRoles:",
        `  default: ${yaml(selector)}`,
        ...(i.tiers?.small ? [`  smol: ${yaml(`easyswitch/${i.tiers.small}`)}`, `  tiny: ${yaml(`easyswitch/${i.tiers.small}`)}`] : []),
        "",
      ].join("\n"),
    },
  };
}

const DROID_MODEL_ID = "custom:EasySwitch-0";
const droidHome = (i: LaunchInput) => join(i.sessionDir, "factory-home");

/** Droid reads $FACTORY_HOME_OVERRIDE/.factory/settings.json. The key stays in that file. */
function droidSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = droidHome(i);
  const entry: Record<string, string | boolean> = {
    id: DROID_MODEL_ID,
    displayName: "EasySwitch",
    model: i.model,
    baseUrl: `${gateway(i)}/v1`,
    apiKey: i.token,
    provider: "generic-chat-completion-api",
    // This provider hides images unless told otherwise. The gateway accepts them.
    noImageSupport: false,
  };
  const settings: Record<string, unknown> = {
    model: DROID_MODEL_ID,
    customModels: [entry],
  };
  if (i.effort) {
    entry.reasoningEffort = i.effort;
    settings.reasoningEffort = i.effort;
  }
  return {
    command: i.bin,
    args: headless ? ["exec", "--model", DROID_MODEL_ID, i.task ?? ""] : [],
    env: { FACTORY_HOME_OVERRIDE: home },
    files: {
      [join(home, ".factory", "settings.json")]: JSON.stringify(settings, null, 2),
    },
  };
}

const CLINE_PROVIDER = "openai-compatible";
const clineHome = (i: LaunchInput) => join(i.sessionDir, "cline-home");

/** Cline reads $CLINE_DIR/data/settings. The key stays in providers.json. */
function clineSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const data = join(clineHome(i), "data", "settings");
  const settings: Record<string, unknown> = {
    provider: CLINE_PROVIDER,
    apiKey: i.token,
    model: i.model,
    baseUrl: `${gateway(i)}/v1`,
  };
  if (i.effort === "none") settings.reasoning = { enabled: false };
  else if (i.effort) settings.reasoning = { enabled: true, effort: i.effort };
  return {
    command: i.bin,
    args: [
      ...(i.effort ? ["--thinking", i.effort] : []),
      ...(headless ? [i.task ?? ""] : []),
    ],
    env: { CLINE_DIR: clineHome(i) },
    files: {
      [join(data, "providers.json")]: JSON.stringify({
        version: 1,
        lastUsedProvider: CLINE_PROVIDER,
        modes: {},
        providers: {
          [CLINE_PROVIDER]: {
            settings,
            updatedAt: new Date().toISOString(),
            tokenSource: "manual",
          },
        },
      }, null, 2),
      [join(data, "models.json")]: JSON.stringify({
        providers: {
          [CLINE_PROVIDER]: {
            provider: { name: "EasySwitch", baseUrl: `${gateway(i)}/v1`, defaultModelId: i.model },
            models: {
              [i.model]: {
                id: i.model,
                name: i.model,
                capabilities: ["streaming", "tools", "images", "reasoning"],
              },
            },
          },
        },
      }, null, 2),
    },
  };
}

const GOOSE_PROVIDER_ID = "easyswitch";
const gooseRoot = (i: LaunchInput) => join(i.sessionDir, "goose-root");

/** Goose sends a thinking level for these OpenAI names only. Other models keep the level locally. */
function gooseSendsThinking(model: string): boolean {
  return /(?:^|[-/])(?:o\d+(?:$|-)|gpt-(?:5|6)(?:$|[-.]))/i.test(model);
}

/** Goose reads $GOOSE_PATH_ROOT/config. The key stays in the custom provider file. */
function gooseSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const root = gooseRoot(i);
  const config = join(root, "config");
  const provider = {
    name: GOOSE_PROVIDER_ID,
    engine: "openai",
    display_name: "EasySwitch",
    description: "The model selected in EasySwitch, through its local gateway",
    api_key_env: "",
    base_url: `${gateway(i)}/v1`,
    headers: { Authorization: `Bearer ${i.token}` },
    requires_auth: false,
    skip_canonical_filtering: true,
    dynamic_models: false,
    models: [{ name: i.model, reasoning: gooseSendsThinking(i.model) }],
  };
  return {
    command: i.bin,
    args: headless ? ["run", "--no-session", "-t", i.task ?? ""] : ["session"],
    env: {
      GOOSE_PATH_ROOT: root,
      GOOSE_PROVIDER: GOOSE_PROVIDER_ID,
      GOOSE_MODEL: i.model,
      GOOSE_DISABLE_KEYRING: "1",
    },
    files: {
      [join(config, "custom_providers", `${GOOSE_PROVIDER_ID}.json`)]: JSON.stringify(provider, null, 2),
      [join(config, "config.yaml")]: [
        `active_provider: ${GOOSE_PROVIDER_ID}`,
        "providers:",
        `  ${GOOSE_PROVIDER_ID}:`,
        "    enabled: true",
        `    model: ${JSON.stringify(i.model)}`,
        "    configured: true",
        "",
      ].join("\n"),
    },
  };
}

const crushHome = (i: LaunchInput) => join(i.sessionDir, "crush-home");

/** Crush reads $CRUSH_GLOBAL_CONFIG/crush.json, then the data file. The key stays in those files. */
function crushSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = crushHome(i);
  const models = [...new Set([i.model, ...(i.tiers?.small ? [i.tiers.small] : [])])];
  const selected: Record<string, unknown> = { provider: "easyswitch", model: i.model };
  if (i.effort) selected.reasoning_effort = i.effort;
  const config = {
    $schema: "https://charm.land/crush.json",
    options: { disable_provider_auto_update: true, disable_default_providers: true },
    providers: {
      easyswitch: {
        // Crush maps this legacy name to its chat completions endpoint.
        type: "openai-compat",
        name: "EasySwitch",
        base_url: `${gateway(i)}/v1`,
        api_key: i.token,
        models: models.map(id => ({
          id,
          name: id,
          // Not a measured window. Crush requires the fields; these are its own fallbacks.
          context_window: 200000,
          default_max_tokens: 16384,
          capabilities: { vision: true },
          reasoning: {
            thinking: "toggleable",
            effort_levels: ["low", "medium", "high"].map(value => ({ value, display: value })),
          },
        })),
      },
    },
    models: {
      large: selected,
      ...(i.tiers?.small ? { small: { provider: "easyswitch", model: i.tiers.small } } : {}),
    },
  };
  const body = JSON.stringify(config, null, 2);
  return {
    command: i.bin,
    args: headless ? ["run", i.task ?? ""] : [],
    env: {
      CRUSH_CLEAN: "true",
      CRUSH_GLOBAL_CONFIG: join(home, "config"),
      CRUSH_GLOBAL_DATA: join(home, "data"),
      CRUSH_DATA_DIR: join(home, "project"),
      CRUSH_CACHE_DIR: join(home, "cache"),
      CRUSH_SKILLS_DIR: join(home, "skills"),
      CRUSH_DISABLE_PROVIDER_AUTO_UPDATE: "true",
      CRUSH_DISABLE_DEFAULT_PROVIDERS: "true",
    },
    files: {
      [join(home, "config", "crush.json")]: body,
      [join(home, "data", "crush.json")]: body,
    },
  };
}

const grokHome = (i: LaunchInput) => join(i.sessionDir, "grok-home");

/** Grok Build reads $GROK_HOME/config.toml. The key stays in that file. */
function grokSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = grokHome(i);
  const selector = `easyswitch/${i.model}`;
  const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
  const lines = [
    "[models]",
    `default = ${toml(selector)}`,
    ...(i.effort ? [`default_reasoning_effort = ${toml(i.effort)}`] : []),
    "",
    "[features]",
    "campaigns = false",
    "",
    "[cli]",
    "auto_update = false",
    "",
    `[model.${toml(selector)}]`,
    `model = ${toml(i.model)}`,
    `name = ${toml(i.model)}`,
    `base_url = ${toml(`${gateway(i)}/v1`)}`,
    `api_key = ${toml(i.token)}`,
    'api_backend = "chat_completions"',
    "supports_reasoning_effort = true",
    "supports_backend_search = false",
    `reasoning_efforts = [${efforts.map(toml).join(", ")}]`,
    "",
  ];
  return {
    command: i.bin,
    args: [
      ...(headless ? ["-p", i.task ?? ""] : []),
      "-m", selector,
      ...(i.effort ? ["--effort", i.effort] : []),
    ],
    env: { GROK_HOME: home, GROK_DISABLE_AUTOUPDATER: "1" },
    files: { [join(home, "config.toml")]: lines.join("\n") },
  };
}

const minimaxHome = (i: LaunchInput) => join(i.sessionDir, "minimax-home");
const minimaxEfforts = ["low", "medium", "high", "xhigh", "max"];

/** One MiniMax model entry. The key has no slash; `none` is not an effort it can ask for. */
function minimaxModel(id: string, effort?: string): string[] {
  return [
    `      ${yaml(flatModelId(id))}:`,
    `        name: ${yaml(id)}`,
    "        reasoning: true",
    "        thinking:",
    `          effortOptions: [${minimaxEfforts.join(", ")}]`,
    ...(effort ? [`          defaultEffort: ${yaml(effort)}`] : []),
    "        compat:",
    "          allowEmptySignature: true",
  ];
}

/** MiniMax Code reads $MINIMAX_DATA_DIR/config.yaml. The key stays in that file. */
function minimaxSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = minimaxHome(i);
  const models = [...new Set([i.model, ...(i.tiers?.small ? [i.tiers.small] : [])])];
  const ref = `custom_provider:easyswitch/${flatModelId(i.model)}`;
  const lines = [
    `defaultModel: ${yaml(ref)}`,
    ...(i.tiers?.small ? [`defaultLightModel: ${yaml(`custom_provider:easyswitch/${flatModelId(i.tiers.small)}`)}`] : []),
    "custom_provider:",
    "  easyswitch:",
    "    name: easyswitch",
    "    kind: custom",
    "    enabled: true",
    "    api: anthropic-messages",
    "    options:",
    `      baseURL: ${yaml(gateway(i))}`,
    `      apiKey: ${yaml(i.token)}`,
    "      authMode: api-key",
    "      headers:",
    `        Authorization: ${yaml(`Bearer ${i.token}`)}`,
    "        User-Agent: minimax-code",
    "    models:",
    ...models.flatMap(model => minimaxModel(model, model === i.model ? i.effort : undefined)),
    "",
  ];
  return {
    command: i.bin,
    args: headless ? ["exec", "--model", ref, ...(i.effort ? ["--effort", i.effort] : []), i.task ?? ""] : [],
    env: { MINIMAX_DATA_DIR: home },
    files: { [join(home, "config.yaml")]: lines.join("\n") },
  };
}

const qoderHome = (i: LaunchInput) => join(i.sessionDir, "qoder-home");
const qoderEfforts = ["low", "medium", "high", "xhigh", "max"];

/** One Qoder model. No context window is invented; vision is not claimed. */
function qoderModel(id: string): Record<string, unknown> {
  return {
    model: id,
    displayName: id,
    capabilities: {
      tools: true,
      vision: false,
      thinking: {
        modes: ["enabled"],
        supportsEffort: true,
        supportedEffortLevels: qoderEfforts,
        requiresBudgetForEnabled: false,
      },
    },
  };
}

/** Qoder CLI reads $QODER_CONFIG_DIR/settings.json. The key stays in that file. */
function qoderSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = qoderHome(i);
  const settings = join(home, "settings.json");
  const selector = `easyswitch/${i.model}`;
  const model: Record<string, unknown> = { name: selector };
  if (i.effort) {
    model.reasoningEffort = i.effort;
    model.preferences = { [selector]: { reasoning: { effort: i.effort } } };
  }
  const body = {
    providers: {
      easyswitch: {
        displayName: "EasySwitch",
        protocol: "openai",
        baseUrl: `${gateway(i)}/v1`,
        apiKey: i.token,
        model: i.model,
        models: [qoderModel(i.model)],
      },
    },
    model,
  };
  return {
    command: i.bin,
    args: [
      "--settings", settings,
      "--model", selector,
      ...(i.effort ? ["--reasoning-effort", i.effort] : []),
      ...(headless ? ["-p", i.task ?? ""] : []),
    ],
    env: { QODER_CONFIG_DIR: home },
    files: { [settings]: JSON.stringify(body, null, 2) },
  };
}

const codebuddyHome = (i: LaunchInput) => join(i.sessionDir, "codebuddy-home");
const codebuddyEfforts = ["low", "medium", "high", "xhigh", "max"];

/** One CodeBuddy model. The url is the full Chat Completions path. No context size is invented. */
function codebuddyEntry(id: string, url: string, token: string, effort?: string): Record<string, unknown> {
  const reasoning: Record<string, unknown> = { supportedEfforts: codebuddyEfforts, canDisableThinking: false };
  if (effort) reasoning.defaultEffort = effort;
  return {
    id,
    name: id,
    vendor: "easyswitch",
    apiKey: token,
    url,
    supportsToolCall: true,
    supportsImages: false,
    supportsReasoning: true,
    reasoning,
  };
}

/** CodeBuddy reads $WORKBUDDY_CONFIG_DIR/models.json. The key stays in that file. */
function codebuddySpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = codebuddyHome(i);
  const url = `${gateway(i)}/v1/chat/completions`;
  const ids = [...new Set([i.model, ...(i.tiers?.small ? [i.tiers.small] : []), ...(i.tiers?.subagent ? [i.tiers.subagent] : [])])];
  const models = ids.map(id => codebuddyEntry(id, url, i.token, id === i.model ? i.effort : undefined));
  const main = models.find(entry => entry.id === i.model);
  if (main && i.tiers?.small) main.relatedModels = { lite: i.tiers.small };
  const env: Record<string, string> = {
    WORKBUDDY_CONFIG_DIR: home,
    CODEBUDDY_CONFIG_DIR: home,
    CODEBUDDY_MODEL: i.model,
  };
  const unset = ["CODEBUDDY_API_KEY", "CODEBUDDY_AUTH_TOKEN", "CODEBUDDY_BASE_URL", "CODEBUDDY_BIG_SLOW_MODEL"];
  if (i.tiers?.small) env.CODEBUDDY_SMALL_FAST_MODEL = i.tiers.small;
  else unset.push("CODEBUDDY_SMALL_FAST_MODEL");
  if (i.tiers?.subagent) env.CODEBUDDY_CODE_SUBAGENT_MODEL = i.tiers.subagent;
  else unset.push("CODEBUDDY_CODE_SUBAGENT_MODEL");
  const settings: Record<string, unknown> = { model: i.model };
  if (i.tiers?.small) settings.variantModels = { lite: i.tiers.small };
  return {
    command: i.bin,
    args: ["--model", i.model, ...(headless ? ["-p", i.task ?? ""] : [])],
    env,
    unset,
    files: {
      [join(home, "models.json")]: JSON.stringify({ models, availableModels: ids }, null, 2),
      [join(home, "settings.json")]: JSON.stringify(settings, null, 2),
    },
  };
}

const openclawHome = (i: LaunchInput) => join(i.sessionDir, "openclaw-home");
const openclawState = (i: LaunchInput) => join(openclawHome(i), "state");
const openclawConfigPath = (i: LaunchInput) => join(openclawHome(i), "openclaw.json");
const openclawRef = (model: string) => "easyswitch/" + model;

/** OpenClaw's provider entry. No context size is invented; vision is not claimed. */
function openclawConfig(i: LaunchInput): string {
  const ref = openclawRef(i.model);
  return JSON.stringify({
    models: {
      providers: {
        easyswitch: {
          baseUrl: gateway(i) + "/v1",
          apiKey: i.token,
          api: "openai-completions",
          models: [{ id: i.model, name: i.model, input: ["text"], reasoning: true }],
        },
      },
    },
    agents: {
      defaults: {
        model: ref,
        models: { [ref]: {} },
      },
    },
  }, null, 2);
}

/** OpenClaw reads $OPENCLAW_CONFIG_PATH. The key stays in that file. */
function openclawSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const state = openclawState(i);
  const config = openclawConfigPath(i);
  const ref = openclawRef(i.model);
  return {
    command: i.bin,
    args: headless
      ? ["agent", "exec", "--config", config, "--model", ref, ...(i.effort ? ["--thinking", i.effort] : []), i.task ?? ""]
      : ["tui", "--local", ...(i.effort ? ["--thinking", i.effort] : [])],
    env: { OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: config },
    unset: ["OPENCLAW_PROFILE"],
    files: { [config]: openclawConfig(i) },
  };
}

const traeHome = (i: LaunchInput) => join(i.sessionDir, "trae-home");

/** Trae Agent's YAML. The key stays in this file. No context size is invented. */
function traeConfig(i: LaunchInput): string {
  return [
    "model_providers:",
    "  easyswitch:",
    `    api_key: ${q(i.token)}`,
    "    provider: openai",
    `    base_url: ${q(gateway(i) + "/v1")}`,
    "models:",
    "  easyswitch:",
    "    model_provider: easyswitch",
    `    model: ${q(i.model)}`,
    "    temperature: 0.5",
    "    top_p: 1",
    "    top_k: 0",
    "    parallel_tool_calls: true",
    "    max_retries: 10",
    "agents:",
    "  trae_agent:",
    "    model: easyswitch",
    "    max_steps: 200",
    "    enable_lakeview: false",
    "",
  ].join("\n");
}

/** Trae Agent reads --config-file. The key stays in that file. */
function traeSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = traeHome(i);
  const config = join(home, "trae_config.yaml");
  const trajectory = join(home, "trajectory.json");
  return {
    command: i.bin,
    args: headless
      ? ["run", i.task ?? "", "--config-file", config, "--trajectory-file", trajectory, "--console-type", "simple"]
      : ["interactive", "--config-file", config, "--trajectory-file", trajectory],
    env: {},
    unset: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "TRAE_CONFIG_FILE"],
    files: { [config]: traeConfig(i) },
  };
}

const atomcodeHome = (i: LaunchInput) => join(i.sessionDir, "atomcode-home");
const atomcodeKey = (model: string) => "easyswitch/" + model;
const atomcodeEfforts = ["low", "medium", "high", "xhigh", "max"];

/** AtomCode's config. The key stays in this file. 128000 is AtomCode's stand-in, not a measured window. */
function atomcodeConfig(i: LaunchInput): string {
  const key = atomcodeKey(i.model);
  const levels = atomcodeEfforts.map(level => q(level)).join(", ");
  return [
    "auto_update = false",
    `default_provider = ${q(key)}`,
    `default_model = ${q(key)}`,
    "",
    "[provider_accounts.easyswitch]",
    "provider = \"openai-compatible\"",
    `base_url = ${q(gateway(i) + "/v1")}`,
    `api_key = ${q(i.token)}`,
    "",
    `[models.${q(key)}]`,
    "account = \"easyswitch\"",
    `model = ${q(i.model)}`,
    "context_window = 128000",
    "supports_vision = false",
    `reasoning_effort_levels = [${levels}]`,
    ...(i.effort ? [`reasoning_effort = ${q(i.effort)}`] : []),
    "",
  ].join("\n");
}

/** AtomCode reads --config and $ATOMCODE_HOME. The key stays in the file. */
function atomcodeSpec(i: LaunchInput, headless: boolean): LaunchSpec {
  const home = atomcodeHome(i);
  const config = join(home, "config.toml");
  return {
    command: i.bin,
    args: ["--config", config, ...(headless ? ["-p", i.task ?? "", "--ephemeral"] : [])],
    env: { ATOMCODE_HOME: home },
    unset: ["ATOMCODE_SEED_CONFIG"],
    files: { [config]: atomcodeConfig(i) },
  };
}

function opencodeConfig(i: LaunchInput): string {
  return JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    provider: {
      easyswitch: {
        npm: "@ai-sdk/openai-compatible",
        name: "EasySwitch",
        options: { baseURL: `${gateway(i)}/v1`, apiKey: i.token },
        models: Object.fromEntries([i.model, ...(i.tiers?.small ? [i.tiers.small] : [])].map(m => [m, { name: m.slice(m.indexOf("/") + 1) }])),
      },
    },
    ...(i.tiers?.small ? { small_model: `easyswitch/${i.tiers.small}` } : {}),
  });
}

/**
 * The levels an agent has in its own words, or undefined when it has none of its own. Then any
 * level its model has can be set, and the gateway applies it to the agent's requests, so it can
 * even be changed while a session is running.
 */
export function effortsOf(agentId: string): string[] | undefined {
  const l = LAUNCHERS[agentId];
  return l ? (knownEfforts(agentId)?.levels ?? l.efforts) : [];
}

export function hasLauncher(agentId: string): { interactive: boolean; headless: boolean; verified: boolean; efforts: string[]; anyEffort: boolean; tiers: Array<{ id: string; label: string; hint: string }> } | undefined {
  const l = LAUNCHERS[agentId];
  const own = effortsOf(agentId);
  // `anyEffort`: the agent has no levels of its own, so the model decides which levels there are.
  return l ? { interactive: Boolean(l.interactive), headless: Boolean(l.headless), verified: l.verified, efforts: own ?? [], anyEffort: own === undefined, tiers: l.tiers ?? [] } : undefined;
}

export function newSessionDir(): string {
  return mkdtempSync(join(tmpdir(), "easyswitch-session-"));
}

/** Writes the spec's files under the session dir. */
export function materialize(spec: LaunchSpec, sessionDir: string): void {
  for (const [rel, content] of Object.entries(spec.files ?? {})) {
    const path = isAbsolute(rel) ? rel : join(sessionDir, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content, { mode: 0o600 });
  }
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** The spec as one shell line: `env -u … VAR=… command args`. For a Terminal window. */
export function commandLine(spec: LaunchSpec): string {
  const sets = Object.entries(spec.env).map(([k, v]) => `${k}=${shellQuote(v)}`);
  const unsets = (spec.unset ?? []).flatMap(v => ["-u", v]);
  return ["env", ...unsets, ...sets, shellQuote(spec.command), ...spec.args.map(shellQuote)].join(" ");
}

export interface RunResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
}

/**
 * Hands one task to an agent and waits for its answer (headless form). The
 * agent runs in `cwd` (the user's project) with a private session directory
 * that is removed afterwards; output is capped so a runaway agent cannot fill memory.
 */
export async function runHeadless(
  agentId: string, input: Omit<LaunchInput, "token" | "sessionDir" | "mcp">,
  opts: { cwd?: string; timeoutMs?: number; maxBytes?: number; depth?: number; attachMcp?: boolean; signal?: AbortSignal } = {},
): Promise<RunResult> {
  const launcher = LAUNCHERS[agentId];
  if (!launcher?.headless) throw new Error("这个 agent 还没有无界面的调用方式");
  const sessionDir = newSessionDir();
  const token = sessionToken(agentId);
  // The called agent can call one level further down (the depth rides in the MCP headers).
  const mcp = opts.attachMcp === false ? undefined : mcpEndpoint(input.port, token, opts.depth ?? 1);
  const spec = launcher.headless({ ...input, token, sessionDir, ...(mcp ? { mcp } : {}) });
  materialize(spec, sessionDir);
  const env: NodeJS.ProcessEnv = { ...process.env, ...spec.env };
  for (const name of spec.unset ?? []) delete env[name];
  const max = opts.maxBytes ?? 2_000_000;
  try {
    return await new Promise<RunResult>(resolve => {
      const child = spawn(spec.command, spec.args, { cwd: opts.cwd ?? sessionDir, env, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      let timedOut = false;
      const add = (d: Buffer) => { if (output.length < max) output += d.toString("utf8"); };
      child.stdout.on("data", add);
      child.stderr.on("data", add);
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, opts.timeoutMs ?? 300_000);
      // A stop request ends the run: politely first, then for good.
      opts.signal?.addEventListener("abort", () => {
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 3000).unref();
      }, { once: true });
      child.on("close", code => { clearTimeout(timer); resolve({ exitCode: code, output: output.trim(), timedOut }); });
      child.on("error", error => { clearTimeout(timer); resolve({ exitCode: null, output: String(error.message), timedOut }); });
    });
  } finally {
    rmSync(sessionDir, { recursive: true, force: true });
  }
}

export { run as _run };
