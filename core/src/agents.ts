import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Every coding agent we know of, and how far EasySwitch can go with each.
 * Entries come from a survey of what opencodex (MIT), Magpie (MIT) and CC Switch
 * list as supported, plus the vendors' own agents; the survey and the per-agent
 * launch hooks are recorded in PROVENANCE.md. Detection is read-only: a binary
 * on PATH or an app bundle, nothing is started. An app bundle's version is
 * read from its Info.plist; a command that is not inside an app has no version.
 *
 * support:
 *  - "ready"   EasySwitch can start an augmented session on the user's models.
 *  - "planned" speaks an open protocol with a per-launch override; being added.
 *  - "open"    closed or login-bound: EasySwitch can only detect and open it.
 */
export type AgentSupport = "ready" | "planned" | "open";
export type AgentKind = "cli" | "desktop" | "ide";
export type WireProtocol = "responses" | "anthropic" | "chat" | "gemini";

export interface AgentInfo {
  id: string;
  name: string;
  vendor: string;
  kind: AgentKind;
  support: AgentSupport;
  /** What it speaks to a custom endpoint; empty for closed agents. */
  protocols: WireProtocol[];
  icon: string;
  /** Command names to look for on PATH. */
  bins?: string[];
  /** App bundle names under /Applications or ~/Applications. */
  apps?: string[];
  /** Extra absolute paths that count as installed. */
  paths?: string[];
  /** One honest line: how it is wired, or why it cannot be. */
  note: string;
}

const A = (id: string, name: string, vendor: string, kind: AgentKind, support: AgentSupport, protocols: WireProtocol[], icon: string, note: string, find: Pick<AgentInfo, "bins" | "apps" | "paths"> = {}): AgentInfo =>
  ({ id, name, vendor, kind, support, protocols, icon, note, ...find });

export const AGENTS: AgentInfo[] = [
  // Ready
  A("codex", "ChatGPT", "OpenAI", "desktop", "ready", ["responses"], "openai", "命令行和桌面端；每次启动单独指向 EasySwitch，不改 ~/.codex", { bins: ["codex"], apps: ["ChatGPT"] }),
  A("claude", "Claude Code", "Anthropic", "cli", "ready", ["anthropic"], "claudecode-color", "环境变量 + --settings，只对这一次启动生效；Claude 订阅流量不经过 EasySwitch", { bins: ["claude"], paths: [join(homedir(), ".local/bin/claude")] }),

  // Planned: open protocol, per-launch override exists
  A("qwen-code", "Qwen Code", "阿里", "cli", "planned", ["chat"], "qwen-color", "OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL", { bins: ["qwen"] }),
  A("gemini-cli", "Gemini CLI", "Google", "cli", "ready", ["gemini"], "gemini-color", "GOOGLE_GEMINI_BASE_URL / GEMINI_API_KEY（网关已提供 Gemini 协议入口）", { bins: ["gemini"] }),
  A("opencode", "opencode", "sst", "cli", "planned", ["chat", "anthropic", "responses"], "opencode", "OPENCODE_CONFIG_CONTENT 内联配置", { bins: ["opencode"] }),
  A("dsh", "DeepSeek Harness", "深度求索", "cli", "planned", ["chat"], "deepseek-harness", "dsh --patch 每次启动叠加一层配置", { bins: ["dsh"], apps: ["DeepSeek Harness"], paths: ["/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"] }),
  A("kimi-cli", "Kimi Code", "月之暗面", "cli", "planned", ["chat"], "kimi-color", "KIMI_CODE_HOME 临时目录 + 配置", { bins: ["kimi"] }),
  A("copilot-cli", "Copilot CLI", "GitHub", "cli", "planned", ["chat", "anthropic"], "github-copilot-color", "官方 BYOK：COPILOT_PROVIDER_BASE_URL / TYPE / API_KEY", { bins: ["copilot"] }),
  A("hermes", "Hermes Agent", "Nous", "cli", "ready", ["chat"], "hermes-agent", "私有 HERMES_HOME 临时目录，不碰 ~/.hermes（已在真实程序上跑通）", { bins: ["hermes"], paths: [join(homedir(), ".local/bin/hermes")], apps: ["Hermes"] }),
  A("pi", "Pi", "pi-mono", "cli", "planned", ["chat", "anthropic", "responses"], "pi", "PI_CODING_AGENT_DIR 临时目录 + models.json", { bins: ["pi"] }),
  A("omp", "Oh My Pi", "社区", "cli", "planned", ["chat"], "oh-my-pi", "PI_CODING_AGENT_DIR 临时目录 + models.yml", { bins: ["omp"] }),
  A("droid", "Droid", "Factory", "cli", "planned", ["chat", "anthropic", "responses"], "factory-droid", "FACTORY_HOME_OVERRIDE 临时目录 + customModels", { bins: ["droid"] }),
  A("cline", "Cline CLI", "Cline", "cli", "planned", ["chat", "anthropic"], "cline-color", "CLINE_DIR 临时目录 + providers.json", { bins: ["cline"] }),
  A("aider", "Aider", "社区", "cli", "planned", ["chat", "anthropic"], "letter:A", "--openai-api-base / --openai-api-key / --model", { bins: ["aider"] }),
  A("goose", "Goose", "Block", "cli", "planned", ["chat"], "letter:G", "GOOSE_PATH_ROOT 临时目录 + custom_providers", { bins: ["goose"], apps: ["Goose"] }),
  A("crush", "Crush", "Charm", "cli", "planned", ["chat", "anthropic"], "letter:C", "CRUSH_GLOBAL_CONFIG 临时目录 + crush.json", { bins: ["crush"] }),
  A("grok-build", "Grok Build", "xAI", "cli", "planned", ["chat"], "grok", "GROK_HOME 临时目录 + config.toml", { bins: ["grok"] }),
  A("minimax-code", "MiniMax Code", "MiniMax", "cli", "planned", ["anthropic"], "minimax-color", "MINIMAX_DATA_DIR + config.yaml", { bins: ["mcode"] }),
  A("qoder-cli", "Qoder CLI", "阿里", "cli", "planned", ["chat"], "letter:Q", "QODER_CONFIG_DIR + settings.json（国区 QODERCN_CONFIG_DIR）", { bins: ["qodercli"] }),
  A("codebuddy", "CodeBuddy / WorkBuddy", "腾讯", "cli", "planned", ["chat"], "letter:C", "CODEBUDDY_CONFIG_DIR 临时目录 + models.json，不改 ~/.codebuddy", { bins: ["codebuddy"], apps: ["WorkBuddy"] }),
  A("openclaw", "OpenClaw", "社区", "cli", "planned", ["chat", "anthropic"], "openclaw", "OPENCLAW_CONFIG_PATH 临时目录 + openclaw.json，不改 ~/.openclaw", { bins: ["openclaw"] }),
  A("trae-agent", "Trae Agent", "字节跳动", "cli", "planned", ["chat", "anthropic"], "letter:T", "开源命令行：--config-file / --model-base-url / --api-key（豆包和火山方舟的模型可用）", { bins: ["trae-cli"] }),
  A("atomcode", "Atomcode", "AtomGit", "cli", "planned", ["chat"], "letter:A", "ATOMCODE_HOME + config.toml", { bins: ["atomcode"] }),

  // Open: closed or login-bound; detect and open only
  A("cursor", "Cursor", "Cursor", "ide", "open", [], "cursor-color", "请求走 Cursor 自己的服务器，没有本地可改的端点；只能检测并打开", { bins: ["cursor", "cursor-agent"], apps: ["Cursor"] }),
  A("trae", "Trae", "字节跳动", "ide", "open", [], "letter:T", "闭源 IDE，自定义模型只能在它的界面里手动添加；只能检测并打开", { apps: ["Trae", "Trae CN"] }),
  A("antigravity", "Antigravity", "Google", "ide", "open", [], "antigravity-color", "绑定 Google 登录，没有自定义端点；只能检测并打开", { apps: ["Antigravity"] }),
  A("windsurf", "Windsurf / Devin", "Cognition", "ide", "open", [], "devin", "闭源，没有自定义端点；只能检测并打开", { apps: ["Windsurf", "Wind"], bins: ["windsurf", "devin"] }),
  A("kiro", "Kiro", "AWS", "ide", "open", [], "kiro-color", "绑定 AWS 登录；只能检测并打开", { apps: ["Kiro"], bins: ["kiro-cli", "kiro"] }),
  A("amp", "Amp", "Sourcegraph", "cli", "open", [], "letter:A", "绑定账号，没有自定义端点；只能检测并打开", { bins: ["amp"] }),
  A("zcode", "Z Code", "智谱", "desktop", "open", ["anthropic"], "zcode", "只有全局配置文件，没有按次启动的覆盖办法；暂只检测并打开", { apps: ["Z Code", "ZCode"], paths: [join(homedir(), ".zcode")] }),
  A("doubao", "豆包", "字节跳动", "desktop", "open", [], "letter:豆", "聊天客户端，没有自定义端点入口；只能检测并打开（豆包的模型可通过火山方舟接入）", { apps: ["Doubao", "豆包"] }),
  A("claude-desktop", "Claude Desktop", "Anthropic", "desktop", "open", [], "claude-color", "桌面应用走自己的登录，没有按次覆盖的端点；只检测并打开，不改它的配置", { apps: ["Claude"] }),
  A("zed", "Zed", "Zed", "ide", "open", [], "letter:Z", "编辑器的模型配置不由 EasySwitch 写入；只检测并打开", { apps: ["Zed"], bins: ["zed"] }),
  A("vscode", "VS Code", "Microsoft", "ide", "open", [], "letter:V", "编辑器本身没有可按次覆盖的模型端点；只检测并打开", { apps: ["Visual Studio Code"], bins: ["code"] }),
  A("vscode-insiders", "VS Code Insiders", "Microsoft", "ide", "open", [], "letter:V", "Insiders 版同样只检测并打开，不写它的设置", { apps: ["Visual Studio Code - Insiders"], bins: ["code-insiders"] }),
  A("vscodium", "VSCodium", "VSCodium", "ide", "open", [], "letter:V", "只检测并打开，不写 VSCodium 的设置", { apps: ["VSCodium"], bins: ["codium"] }),
  A("grok-app", "Grok", "xAI", "desktop", "open", [], "grok", "Grok 桌面应用走自己的登录；只检测并打开", { apps: ["Grok"] }),
  A("raycast", "Raycast", "Raycast", "desktop", "open", [], "letter:R", "启动器里的 AI 没有可按次覆盖的端点；只检测并打开", { apps: ["Raycast"], bins: ["raycast"] }),
  A("cherry-studio", "Cherry Studio", "Cherry Studio", "desktop", "open", [], "letter:C", "只检测并打开，不写 Cherry Studio 的配置", { apps: ["Cherry Studio"] }),
  A("cc-haha", "cc-haha", "社区", "desktop", "open", [], "claude-color", "只检测并打开，不写它的配置", { apps: ["Claude Code Haha"], bins: ["cc-haha"] }),
  A("claude-science", "Claude Science", "Anthropic", "desktop", "open", [], "claude-color", "研究应用走自己的登录；只检测并打开，不改它的配置", { apps: ["Claude Science"], bins: ["claude-science"] }),
  A("dim", "Dim", "arcships", "cli", "open", [], "letter:D", "命令行是 dima；只检测并打开，不写它的配置", { bins: ["dima"] }),
  A("openchamber", "OpenChamber", "社区", "desktop", "open", [], "letter:O", "只检测并打开，不写它的配置", { apps: ["OpenChamber"], bins: ["openchamber"] }),
  A("copilot-app", "GitHub Copilot", "GitHub", "desktop", "open", [], "github-copilot-color", "桌面应用和命令行分开检测；只检测并打开，不改它的配置", { apps: ["GitHub Copilot"] }),
  A("t3-code", "T3 Code", "社区", "desktop", "open", [], "letter:T", "只检测并打开，不写它的配置", { apps: ["T3 Code", "T3 Code (Alpha)"] }),
  A("alma", "Alma", "社区", "desktop", "open", [], "letter:A", "只检测并打开，不写它的配置", { apps: ["Alma"] }),
  A("aionui", "AionUi", "社区", "desktop", "open", [], "letter:A", "只检测并打开，不写它的数据库", { apps: ["AionUi"] }),
  A("agy", "Antigravity CLI", "Google", "cli", "open", [], "antigravity-color", "命令行是 agy；只检测并打开，不写它的配置", { bins: ["agy"] }),
  A("astrbot", "AstrBot", "社区", "cli", "open", [], "letter:A", "只检测并打开，不写它的配置", { bins: ["astrbot"] }),
  A("commandcode", "Command Code", "社区", "cli", "open", [], "letter:C", "命令行是 command-code；只检测并打开，不写它的配置", { bins: ["command-code"] }),
  A("empryo", "Empryo", "社区", "cli", "open", [], "letter:E", "只检测并打开，不写它的配置", { bins: ["empryo"] }),
  A("jcode", "jcode", "社区", "cli", "open", [], "letter:J", "只检测并打开，不写它的配置", { bins: ["jcode"] }),
  A("kigi", "Kigi", "社区", "cli", "open", [], "letter:K", "命令行是 kigi；只检测并打开，不写它的配置", { bins: ["kigi"] }),
  A("mothx", "MothX", "社区", "cli", "open", [], "letter:M", "只检测并打开，不写它的配置", { bins: ["mothx"] }),
  A("penguin", "PenguinHarness", "社区", "cli", "open", [], "letter:P", "只检测并打开，不写它的配置", { bins: ["penguin"] }),
  A("qwenpaw", "QwenPaw", "社区", "cli", "open", [], "letter:Q", "只检测并打开，不写它的配置", { bins: ["qwenpaw"] }),
  A("shelley", "Shelley", "社区", "cli", "open", [], "letter:S", "只检测并打开，不写它的配置", { bins: ["shelley"] }),
  A("miniq", "miniQ", "社区", "cli", "open", [], "letter:M", "只检测并打开，不写它的配置", { bins: ["miniq"] }),
  A("hanako", "OpenHanako", "社区", "desktop", "open", [], "letter:H", "只检测并打开，不写它的配置", { apps: ["HanaAgent"] }),
  A("kirocrew", "Kiro Crew", "AWS", "desktop", "open", [], "letter:K", "只检测并打开，不写它的配置", { apps: ["KiroCrew", "Kiro Crew"] }),
  A("liveagent", "LiveAgent", "社区", "desktop", "open", [], "letter:L", "只检测并打开，不写它的配置", { apps: ["LiveAgent"] }),
  A("newmax", "NewMax", "社区", "desktop", "open", [], "letter:N", "只检测并打开，不写它的配置", { apps: ["NewMax"] }),
  A("openbot", "OpenBot", "社区", "desktop", "open", [], "letter:O", "只检测并打开，不写它的配置", { apps: ["OpenBot"] }),
  A("openmausbot", "OpenMausBot", "社区", "desktop", "open", [], "letter:O", "只检测并打开，不写它的配置", { apps: ["OpenMausBot"] }),
  A("openpencil", "OpenPencil", "社区", "desktop", "open", [], "letter:O", "只检测并打开，不写它的配置", { apps: ["OpenPencil"] }),
  A("pi-desktop", "PI-Desktop", "社区", "desktop", "open", [], "letter:P", "只检测并打开，不写它的配置", { apps: ["PI-Desktop"] }),
  A("popagent", "PopAgent", "社区", "desktop", "open", [], "letter:P", "只检测并打开，不写它的配置", { apps: ["PopAgent"] }),
  A("tinycast", "Tinycast", "社区", "desktop", "open", [], "letter:T", "只检测并打开，不写它的配置", { apps: ["Tinycast"] }),
  A("cindy", "Cindy", "社区", "desktop", "open", [], "letter:C", "只检测并打开，不写它的配置", { apps: ["Cindy"] }),
  A("workbuddy-ai", "WorkBuddy AI", "腾讯", "desktop", "open", [], "letter:W", "国际版只检测并打开，不写它的配置", { apps: ["WorkBuddy AI"] }),
  A("mimocode", "MiMo Code", "小米", "cli", "open", [], "letter:M", "命令行是 mimo；只检测并打开，不写它的配置", { bins: ["mimo"] }),
  A("deveco", "DevEco Code", "华为", "cli", "open", [], "letter:D", "只检测并打开，不写它的配置", { bins: ["deveco"] }),
  A("aside", "Aside", "社区", "cli", "open", [], "letter:A", "只检测并打开，不写它的配置", { bins: ["aside"] }),
  A("paimon", "Paimon", "社区", "cli", "open", [], "letter:P", "只检测并打开，不写它的配置", { bins: ["paimon"] }),
  A("qoder-cn", "Qoder CN", "阿里", "cli", "open", [], "letter:Q", "国区命令行是 qoderclicn；只检测并打开，不写它的配置", { bins: ["qoderclicn", "qodercn"] }),
  A("bub", "Bub", "社区", "cli", "open", [], "letter:B", "只检测并打开，不写它的配置", { bins: ["bub"] }),
  A("ante", "Ante", "社区", "cli", "open", [], "letter:A", "只检测并打开，不写它的配置", { bins: ["ante"] }),
  A("pencil", "Pencil", "社区", "desktop", "open", [], "letter:P", "只检测并打开，不写它的配置", { apps: ["Pencil", "pen.dev"] }),
  A("lody", "Lody", "社区", "desktop", "open", [], "letter:L", "只检测并打开，不写它的配置", { apps: ["Lody", "Lody OSS", "Lody Nightly"] }),
  A("paseo", "Paseo", "社区", "desktop", "open", [], "letter:P", "只检测并打开，不写它的配置", { apps: ["Paseo"] }),
  A("feynman", "Feynman", "社区", "cli", "open", [], "letter:F", "只检测并打开，不写它的配置", { bins: ["feynman"] }),
  A("prime-agent", "Prime Agent", "社区", "cli", "open", [], "letter:P", "只检测并打开，不写它的配置", { bins: ["prime-agent"] }),
  A("omo", "OmO", "社区", "cli", "open", [], "letter:O", "只检测并打开，不写它的配置", { bins: ["omo"] }),
  A("tuanjie-cowork", "Tuanjie Cowork", "团结", "desktop", "open", [], "letter:T", "只检测并打开，不写它的配置", { apps: ["Tuanjie Cowork"] }),
  A("craft-agents", "Craft Agents", "社区", "desktop", "open", [], "letter:C", "只检测并打开，不写它的配置", { apps: ["Craft Agents"], bins: ["craft-agents"] }),
];

export interface DetectedAgent extends AgentInfo {
  installed: boolean;
  /** Where it was found (a path), when installed. */
  where?: string;
  /** Short version from the app bundle, when it has one. */
  version?: string;
}


export function versionFromPlist(text: string): string | undefined {
  const short = text.match(/<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>([^<]*)<\/string>/);
  const build = text.match(/<key>\s*CFBundleVersion\s*<\/key>\s*<string>([^<]*)<\/string>/);
  return cleanVersion(short?.[1] ?? build?.[1] ?? "");
}

function cleanVersion(value: string): string | undefined {
  const version = value.trim();
  if (!version || version.length > 40 || /[\u0000-\u001f]/.test(version)) return undefined;
  return version;
}

function bundleRoot(where: string): string | undefined {
  let candidate = where;
  if (!candidate.endsWith(".app")) {
    try { candidate = realpathSync(where); } catch { return undefined; }
  }
  if (candidate.endsWith(".app")) return candidate;
  const at = candidate.indexOf(".app/");
  return at > 0 ? candidate.slice(0, at + 4) : undefined;
}

function bundleVersion(where: string): string | undefined {
  const root = bundleRoot(where);
  if (!root) return undefined;
  const file = join(root, "Contents", "Info.plist");
  if (!existsSync(file)) return undefined;
  try {
    const buf = readFileSync(file);
    if (buf.subarray(0, 6).toString("utf8") === "bplist") {
      const out = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], { timeout: 1000, encoding: "utf8", maxBuffer: 1_000_000 });
      const parsed = JSON.parse(out) as { CFBundleShortVersionString?: unknown; CFBundleVersion?: unknown };
      const value = typeof parsed.CFBundleShortVersionString === "string" ? parsed.CFBundleShortVersionString : typeof parsed.CFBundleVersion === "string" ? parsed.CFBundleVersion : "";
      return cleanVersion(value);
    }
    return versionFromPlist(buf.toString("utf8"));
  } catch {
    return undefined;
  }
}

function appPath(name: string): string | undefined {
  for (const dir of ["/Applications", join(homedir(), "Applications")]) {
    const p = join(dir, `${name}.app`);
    if (existsSync(p)) return p;
  }
  return undefined;
}

/** One login-shell pass for every command name, so the user's real PATH is used. */
async function resolveBins(names: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!names.length) return found;
  try {
    const script = names.map(n => `p=$(command -v ${JSON.stringify(n)} 2>/dev/null) && printf '%s\\t%s\\n' ${JSON.stringify(n)} "$p"`).join("; ");
    const { stdout } = await run("/bin/zsh", ["-lc", script], { timeout: 10_000 });
    for (const line of stdout.split("\n")) {
      const [name, path] = line.split("\t");
      if (name && path?.startsWith("/")) found.set(name, path);
    }
  } catch {
    // A shell that fails to start just means nothing is found on PATH.
  }
  return found;
}

export async function detectAgents(agents: readonly AgentInfo[] = AGENTS): Promise<DetectedAgent[]> {
  const bins = await resolveBins([...new Set(agents.flatMap(a => a.bins ?? []))]);
  return agents.map(a => {
    const where =
      (a.bins ?? []).map(b => bins.get(b)).find(Boolean)
      ?? (a.paths ?? []).find(p => existsSync(p))
      ?? (a.apps ?? []).map(appPath).find(Boolean);
    const version = where ? bundleVersion(where) : undefined;
    return { ...a, installed: Boolean(where), ...(where ? { where } : {}), ...(version ? { version } : {}) };
  });
}
