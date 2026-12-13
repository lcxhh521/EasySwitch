import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";
import type { SiwcAccount, SiwcStorage } from "./siwc.ts";
import { catalogModels, type CatalogModel } from "./catalog.ts";
import type { Profile } from "./types.ts";
import type { Account, AccountSettings, ClientAccess, DisplaySettings, HarnessBinding, Instruction, Pool, Provider, RequestHook, SavedMcp, Settings, Skill, Subagent } from "./types.ts";

interface StateFile {
  version: 1;
  providers: Provider[];
  bindings: HarnessBinding[];
  accounts?: Account[];
  accountSettings?: AccountSettings;
  display?: DisplaySettings;
  settings?: Settings;
  /** Signed-in ChatGPT plan accounts (tokens are in the Keychain, never here). */
  siwc?: SiwcAccount[];
  siwcHostId?: string;
  pools?: Pool[];
  profiles?: Profile[];
  instructions?: Instruction[];
  skills?: Skill[];
  subagents?: Subagent[];
  hooks?: RequestHook[];
  mcpServers?: SavedMcp[];
  clients?: ClientAccess[];
  /** Per agent, apart from its main model: thinking level and the other models it runs (sub-agent, small tasks). */
  prefs?: Record<string, AgentPrefs>;
}

export interface AgentPrefs {
  effort?: string;
  /** Tier id → `<provider>/<model>`. */
  tiers?: Record<string, string>;
  /** Saved instruction used on this agent's augmented requests. */
  instructionId?: string;
  /** Saved skills added to this agent's augmented requests. */
  skillIds?: string[];
  /** Saved subagent roles added to this agent's augmented requests. */
  subagentIds?: string[];
  /** Conditional hooks for this agent's augmented requests. */
  hookIds?: string[];
  /** Saved MCP servers attached to this agent's augmented launch. */
  mcpIds?: string[];
  /** Models this agent wants in its own menu, as provider/model. */
  shortlist?: string[];
}

const EMPTY: StateFile = { version: 1, providers: [], bindings: [] };
const DEFAULT_ACCOUNT_SETTINGS: AccountSettings = { autoPick: false, defaultRestHours: 5 };

/** One plain line for the profile menu. No source id, key, or token. */
export function profileLine(profile: Profile): string {
  const nameOf = (id: string) => id === "codex" ? "ChatGPT" : id === "claude" ? "Claude Code" : id;
  const bits = profile.bindings.slice(0, 3).map(b => `${nameOf(b.harness)} 用 ${b.model}`);
  if (profile.bindings.length > 3) bits.push(`另外 ${profile.bindings.length - 3} 个`);
  return bits.length ? bits.join("，") : "记下的都会回到原来的方式";
}

/** Providers and bindings, without secrets, in one atomically replaced JSON file. */
export class Store {
  private state: StateFile;
  private readonly file: string;
  /** Where this store lives; files EasySwitch generates (the Codex catalog) go next to it. */
  readonly dir: string;

  constructor(dir: string = dataDir()) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "state.json");
    this.state = this.load();
  }

  private load(): StateFile {
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as StateFile;
      if (parsed.version === 1 && Array.isArray(parsed.providers) && Array.isArray(parsed.bindings)) {
        // Earlier versions kept these on the main-model binding; they belong to the agent, not to its main model.
        for (const b of parsed.bindings as Array<HarnessBinding & { effort?: string; tiers?: Record<string, string> }>) {
          if (!b.effort && !b.tiers) continue;
          parsed.prefs ??= {};
          parsed.prefs[b.harness] = { ...(b.effort ? { effort: b.effort } : {}), ...(b.tiers ? { tiers: b.tiers } : {}), ...(parsed.prefs[b.harness] ?? {}) };
          delete b.effort;
          delete b.tiers;
        }
        return parsed;
      }
    } catch {
      // Missing or unreadable: start empty rather than guess.
    }
    return structuredClone(EMPTY);
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  /** A copy of the on-disk state. Secrets are not in this file. */
  snapshot(): StateFile {
    return structuredClone(this.state);
  }

  /** Replace the saved state from a backup. The caller has already decrypted it. */
  restoreSnapshot(next: StateFile): void {
    if (next?.version !== 1 || !Array.isArray(next.providers) || !Array.isArray(next.bindings)) {
      throw new Error("这份备份不是 EasySwitch 的状态");
    }
    this.state = structuredClone(next);
    this.save();
  }

  providers(): Provider[] {
    return structuredClone(this.state.providers);
  }

  provider(id: string): Provider | undefined {
    const found = this.state.providers.find(p => p.id === id);
    return found ? structuredClone(found) : undefined;
  }

  upsertProvider(provider: Provider): void {
    const index = this.state.providers.findIndex(p => p.id === provider.id);
    if (index >= 0) this.state.providers[index] = provider;
    else this.state.providers.push(provider);
    this.save();
  }

  removeProvider(id: string): void {
    this.state.providers = this.state.providers.filter(p => p.id !== id);
    this.state.bindings = this.state.bindings.filter(b => b.providerId !== id);
    this.save();
  }

  allBindings(): HarnessBinding[] {
    return structuredClone(this.state.bindings);
  }

  binding(harness: HarnessBinding["harness"]): HarnessBinding | undefined {
    const found = this.state.bindings.find(b => b.harness === harness);
    return found ? structuredClone(found) : undefined;
  }

  clearBinding(harness: HarnessBinding["harness"]): void {
    this.state.bindings = this.state.bindings.filter(b => b.harness !== harness);
    this.save();
  }

  setBinding(binding: HarnessBinding): void {
    this.state.bindings = this.state.bindings.filter(b => b.harness !== binding.harness);
    this.state.bindings.push(binding);
    this.save();
  }

  accounts(harness?: Account["harness"]): Account[] {
    const all = structuredClone(this.state.accounts ?? []);
    return harness ? all.filter(a => a.harness === harness) : all;
  }

  account(id: string): Account | undefined {
    const found = (this.state.accounts ?? []).find(a => a.id === id);
    return found ? structuredClone(found) : undefined;
  }

  upsertAccount(account: Account): void {
    const list = this.state.accounts ?? (this.state.accounts = []);
    const index = list.findIndex(a => a.id === account.id);
    if (index >= 0) list[index] = account;
    else list.push(account);
    this.save();
  }

  removeAccount(id: string): void {
    this.state.accounts = (this.state.accounts ?? []).filter(a => a.id !== id);
    this.save();
  }

  profiles(): Profile[] {
    return structuredClone(this.state.profiles ?? []);
  }

  /** Saves what every agent is set to now under a name (a name already used is replaced). */
  saveProfile(name: string): Profile {
    const list = this.state.profiles ?? [];
    const existing = list.find(p => p.name === name);
    const profile: Profile = {
      id: existing?.id ?? `f-${createHash("sha256").update(`${name}${Date.now()}`).digest("hex").slice(0, 6)}`,
      name, bindings: structuredClone(this.state.bindings), prefs: structuredClone(this.state.prefs ?? {}),
      createdAt: new Date().toISOString(),
    };
    this.state.profiles = existing ? list.map(p => (p.id === existing.id ? profile : p)) : [...list, profile];
    this.save();
    return structuredClone(profile);
  }

  /** Puts every agent's settings back as they were when the profile was saved. Providers and pools are not touched. */
  applyProfile(id: string): Profile | undefined {
    const profile = (this.state.profiles ?? []).find(p => p.id === id);
    if (!profile) return undefined;
    // A binding whose provider or pool has since gone is left out, so applying never points an agent at nothing.
    const exists = (b: HarnessBinding) => b.providerId === "pool" ? (this.state.pools ?? []).some(p => p.id === b.model) : this.state.providers.some(p => p.id === b.providerId);
    this.state.bindings = structuredClone(profile.bindings).filter(exists);
    this.state.prefs = structuredClone(profile.prefs);
    this.save();
    return structuredClone(profile);
  }

  removeProfile(id: string): void {
    this.state.profiles = (this.state.profiles ?? []).filter(p => p.id !== id);
    this.save();
  }

  pools(): Pool[] {
    return structuredClone(this.state.pools ?? []);
  }

  pool(id: string): Pool | undefined {
    const found = (this.state.pools ?? []).find(p => p.id === id);
    return found ? structuredClone(found) : undefined;
  }

  upsertPool(pool: Pool): void {
    const list = this.state.pools ?? [];
    const at = list.findIndex(p => p.id === pool.id);
    if (at >= 0) list[at] = structuredClone(pool); else list.push(structuredClone(pool));
    this.state.pools = list;
    this.save();
  }

  removePool(id: string): void {
    this.state.pools = (this.state.pools ?? []).filter(p => p.id !== id);
    this.state.bindings = this.state.bindings.filter(b => !(b.providerId === "pool" && b.model === id));
    this.save();
  }

  /** Every model an agent can be given: each provider's, then the pools. */
  catalog(): CatalogModel[] {
    const own = catalogModels(this.state.providers);
    const have = new Set(own.map(m => `${m.providerId}/${m.model}`));
    const pools: CatalogModel[] = (this.state.pools ?? []).map(pool => {
      const lists = pool.members.filter(m => have.has(m)).map(member => own.find(m => `${m.providerId}/${m.model}` === member)!.efforts);
      return {
        providerId: "pool", providerName: "模型池", model: pool.id,
        efforts: lists.length ? lists[0]!.filter(l => lists.every(x => x.includes(l))) : [],
      };
    }).filter(p => {
      const seen = new Set<string>();
      const reaches = (id: string): boolean => {
        if (seen.has(id)) return false;
        seen.add(id);
        const pool = this.state.pools?.find(item => item.id === id);
        if (!pool) return false;
        return pool.members.some(member => {
          if (have.has(member)) return true;
          if (member.endsWith("/*")) {
            const id = member.slice(0, -2);
            return id.length > 0 && !id.includes("/") && this.state.providers.some(item => item.id === id);
          }
          return member.startsWith("pool/") && reaches(member.slice(5));
        });
      };
      return reaches(p.model);
    });
    return [...own, ...pools];
  }

  prefs(agent: string): AgentPrefs {
    return structuredClone(this.state.prefs?.[agent] ?? {});
  }

  allPrefs(): Record<string, AgentPrefs> {
    return structuredClone(this.state.prefs ?? {});
  }

  /** Changes one agent's preferences. `effort: ""` clears the level; a tier set to `""` clears that tier. */
  setPrefs(agent: string, patch: { effort?: string; tiers?: Record<string, string>; instructionId?: string; skillIds?: string[]; subagentIds?: string[]; hookIds?: string[]; mcpIds?: string[]; shortlist?: string[] }): AgentPrefs {
    const cur = this.prefs(agent);
    const next: AgentPrefs = { ...cur };
    if (patch.effort !== undefined) { if (patch.effort) next.effort = patch.effort; else delete next.effort; }
    if (patch.instructionId !== undefined) { if (patch.instructionId) next.instructionId = patch.instructionId; else delete next.instructionId; }
    if (patch.skillIds !== undefined) { if (patch.skillIds.length) next.skillIds = patch.skillIds; else delete next.skillIds; }
    if (patch.subagentIds !== undefined) { if (patch.subagentIds.length) next.subagentIds = patch.subagentIds; else delete next.subagentIds; }
    if (patch.hookIds !== undefined) { if (patch.hookIds.length) next.hookIds = patch.hookIds; else delete next.hookIds; }
    if (patch.mcpIds !== undefined) { if (patch.mcpIds.length) next.mcpIds = patch.mcpIds; else delete next.mcpIds; }
    if (patch.shortlist !== undefined) { if (patch.shortlist.length) next.shortlist = patch.shortlist; else delete next.shortlist; }
    if (patch.tiers) {
      const tiers = { ...(cur.tiers ?? {}) };
      for (const [k, v] of Object.entries(patch.tiers)) { if (v) tiers[k] = v; else delete tiers[k]; }
      if (Object.keys(tiers).length) next.tiers = tiers; else delete next.tiers;
    }
    this.state.prefs = { ...(this.state.prefs ?? {}) };
    if (Object.keys(next).length) this.state.prefs[agent] = next; else delete this.state.prefs[agent];
    this.save();
    return structuredClone(next);
  }

  instructions(): Instruction[] {
    return structuredClone(this.state.instructions ?? []);
  }

  saveInstructions(list: Instruction[]): void {
    this.state.instructions = structuredClone(list);
    this.save();
  }

  hooks(): RequestHook[] {
    return structuredClone(this.state.hooks ?? []);
  }

  saveHooks(list: RequestHook[]): void {
    const ids = new Set(list.map(item => item.id));
    this.state.hooks = structuredClone(list);
    for (const [agent, prefs] of Object.entries(this.state.prefs ?? {})) {
      if (!prefs.hookIds) continue;
      prefs.hookIds = prefs.hookIds.filter(id => ids.has(id));
      if (!prefs.hookIds.length) delete prefs.hookIds;
      if (!Object.keys(prefs).length) delete this.state.prefs?.[agent];
    }
    this.save();
  }

  subagents(): Subagent[] {
    return structuredClone(this.state.subagents ?? []);
  }

  saveSubagents(list: Subagent[]): void {
    const ids = new Set(list.map(item => item.id));
    this.state.subagents = structuredClone(list);
    for (const [agent, prefs] of Object.entries(this.state.prefs ?? {})) {
      if (!prefs.subagentIds) continue;
      prefs.subagentIds = prefs.subagentIds.filter(id => ids.has(id));
      if (!prefs.subagentIds.length) delete prefs.subagentIds;
      if (!Object.keys(prefs).length) delete this.state.prefs?.[agent];
    }
    this.save();
  }

  skills(): Skill[] {
    return structuredClone(this.state.skills ?? []);
  }

  saveSkills(list: Skill[]): void {
    const ids = new Set(list.map(item => item.id));
    this.state.skills = structuredClone(list);
    for (const prefs of Object.values(this.state.prefs ?? {})) {
      if (!prefs.skillIds) continue;
      prefs.skillIds = prefs.skillIds.filter(id => ids.has(id));
      if (!prefs.skillIds.length) delete prefs.skillIds;
    }
    this.save();
  }

  mcps(): SavedMcp[] {
    return structuredClone(this.state.mcpServers ?? []);
  }

  saveMcps(list: SavedMcp[]): void {
    const ids = new Set(list.map(item => item.id));
    this.state.mcpServers = structuredClone(list);
    for (const [agent, prefs] of Object.entries(this.state.prefs ?? {})) {
      if (!prefs.mcpIds) continue;
      prefs.mcpIds = prefs.mcpIds.filter(id => ids.has(id));
      if (!prefs.mcpIds.length) delete prefs.mcpIds;
      if (!Object.keys(prefs).length) delete this.state.prefs?.[agent];
    }
    this.save();
  }

  clients(): ClientAccess[] {
    return structuredClone(this.state.clients ?? []);
  }

  saveClients(list: ClientAccess[]): void {
    this.state.clients = structuredClone(list);
    this.save();
  }

  /** Where "Sign in with ChatGPT" keeps its account records. */
  siwcStorage(): SiwcStorage {
    return {
      hostId: () => {
        if (!this.state.siwcHostId) {
          this.state.siwcHostId = `urn:uuid:${crypto.randomUUID()}`;
          this.save();
        }
        return this.state.siwcHostId;
      },
      accounts: () => structuredClone(this.state.siwc ?? []),
      save: account => {
        const list = this.state.siwc ?? [];
        const at = list.findIndex(a => a.id === account.id);
        if (at >= 0) list[at] = structuredClone(account); else list.push(structuredClone(account));
        this.state.siwc = list;
        this.save();
      },
      remove: id => {
        this.state.siwc = (this.state.siwc ?? []).filter(a => a.id !== id);
        this.save();
      },
    };
  }

  settings(): Settings {
    return { agentCalls: true, claudeNative: true, ...(this.state.settings ?? {}) };
  }

  setSettings(patch: Partial<Settings>): Settings {
    this.state.settings = { ...this.settings(), ...patch };
    this.save();
    return this.settings();
  }

  display(): DisplaySettings {
    return { currency: "CNY", usdToCny: 7.2, ...(this.state.display ?? {}) };
  }

  setDisplay(patch: Partial<DisplaySettings>): DisplaySettings {
    this.state.display = { ...this.display(), ...patch };
    this.save();
    return this.display();
  }

  accountSettings(): AccountSettings {
    return { ...DEFAULT_ACCOUNT_SETTINGS, ...(this.state.accountSettings ?? {}) };
  }

  setAccountSettings(settings: Partial<AccountSettings>): AccountSettings {
    this.state.accountSettings = { ...this.accountSettings(), ...settings };
    this.save();
    return this.accountSettings();
  }
}

/**
 * A slug from a display name: lowercase ascii, digits and dashes. A name with
 * no ascii letters at all (a Chinese name, say) gets a short stable hash
 * instead of a meaningless "provider".
 */
export function slugify(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    || `p-${createHash("sha256").update(name).digest("hex").slice(0, 6)}`;
  let slug = base;
  for (let n = 2; taken.includes(slug); n += 1) slug = `${base}-${n}`;
  return slug;
}
