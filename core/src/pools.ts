import type { ServerResponse } from "node:http";
import { Writable } from "node:stream";
import { fromClaudeModelId } from "./catalog.ts";
import { modelEfforts } from "./model-efforts.ts";
import type { Store } from "./store.ts";
import type { Pool } from "./types.ts";

/**
 * Model pools: one name, several places to get the model from. A request for `pool/<id>` goes to a
 * member chosen by the pool's strategy, and when that member fails before answering (it is down,
 * out of quota, or refuses the key) the next member is tried, so the agent never notices.
 *
 *   order    the first member that works; the others are the fallback
 *   rotate   members take turns, spreading the load (and the quota)
 *   fastest  the lowest recent successful latency goes first; a member with
 *            no successful sample yet stays after the ones that have one
 *   usage    the fewest recently recorded tokens go first; a member that has
 *            not answered yet stays ahead of the ones that have
 *   weight   the higher saved weight goes first; a member with no weight counts as 1
 *   pace     the member with more of its own weekly token budget left per hour
 *            until Monday goes first. The budget is set by the user. Recorded
 *            tokens are EasySwitch's, not a provider quota, and restart from zero
 *
 * A session that already got a successful answer from one member tries that
 * member first on its next request, so a prompt cache can be reused. A member
 * that is resting is still tried last.
 *
 * A member that has just failed rests for a minute and is tried last until then.
 */

export const POOL_PREFIX = "pool/";
const REST_MS = 60_000;
const resting = new Map<string, number>();
const turns = new Map<string, number>();
const SPEED_SAMPLES = 8;
const speeds = new Map<string, number[]>();
const usage = new Map<string, number>();
const weekUsage = new Map<string, Array<{ at: number; tokens: number }>>();
const sticky = new Map<string, string>();

export function isPoolName(name: string): boolean {
  return name.startsWith(POOL_PREFIX);
}

export function poolOf(store: Store, name: string): Pool | undefined {
  return isPoolName(name) ? store.pool(name.slice(POOL_PREFIX.length)) : undefined;
}

/** Members that still exist, as `<provider>/<model>`. */
export function liveMembers(store: Store, pool: Pool): string[] {
  const have = new Set(store.catalog().filter(m => m.providerId !== "pool").map(m => `${m.providerId}/${m.model}`));
  const pools = new Set(store.pools().map(item => POOL_PREFIX + item.id));
  return pool.members.filter(member => {
    if (have.has(member)) return true;
    if (member.endsWith("/*") && store.provider(member.slice(0, -2))) return true;
    return pools.has(member) && member !== POOL_PREFIX + pool.id;
  });
}

/** Why a pool tries its first live member. No source name, key, or token. */
export interface PoolChoice {
  members: string[];
  reason: string;
}

function strategyReason(strategy: Pool["strategy"]): string {
  switch (strategy) {
    case "rotate": return "按轮流，这次换到下一位";
    case "fastest": return "按速度，最近成功更快的先试";
    case "usage": return "按用量，最近用得少的先试";
    case "week": return "按本周记录，这周用得少的先试";
    case "pace": return "按你设的本周额度，离下周一前每小时还剩更多的先试。这是 EasySwitch 记下的用量，不是厂商额度";
    case "weight": return "按权重，数字更大的先试";
    default: return "按顺序，先试排在前面的";
  }
}

/** The members to try for one request, and why the first one is first. */
export function patternMatch(pattern: string, model: string): boolean {
  const star = pattern.indexOf("*");
  if (star < 0) return pattern === model;
  if (pattern.indexOf("*", star + 1) >= 0) return false;
  const head = pattern.slice(0, star);
  const tail = pattern.slice(star + 1);
  return model.startsWith(head) && model.endsWith(tail) && model.length >= head.length + tail.length;
}

/** Where a requested model should go. A real provider/model wins over a pattern. */
export function routeModel(store: Store, model: string | undefined): { exposed?: string; requested?: string } {
  if (!model) return {};
  if (poolOf(store, model)) return { exposed: model, requested: model.slice(POOL_PREFIX.length) };
  const slash = model.indexOf("/");
  if (slash > 0 && store.provider(model.slice(0, slash))) return { exposed: model };
  const specific = (pattern: string) => pattern.replaceAll("*", "").length;
  const claimed = store.pools().flatMap(pool => (pool.exclusive ?? []).filter(item => patternMatch(item, model)).map(item => ({ pool, specific: specific(item) })));
  if (claimed.length) {
    claimed.sort((a, b) => b.specific - a.specific || a.pool.id.localeCompare(b.pool.id));
    return { exposed: POOL_PREFIX + claimed[0]!.pool.id, requested: model };
  }
  const matches = store.pools().filter(pool => pool.pattern && patternMatch(pool.pattern, model));
  matches.sort((a, b) => specific(b.pattern!) - specific(a.pattern!) || a.id.localeCompare(b.id));
  const found = matches[0];
  if (!found) return { exposed: model };
  return { exposed: POOL_PREFIX + found.id, requested: model };
}

function materialize(member: string, requested?: string): string | undefined {
  if (!member.endsWith("/*")) return member;
  if (!requested || requested.includes("/") || requested.includes("*")) return undefined;
  return member.slice(0, -2) + "/" + requested;
}

export function poolChoice(store: Store, name: string, sessionId?: string, requested?: string, stack: string[] = [], intentMember?: string): PoolChoice | undefined {
  const pool = poolOf(store, name);
  if (!pool || stack.includes(pool.id)) return undefined;
  let members = liveMembers(store, pool);
  if (pool.strategy === "rotate" && members.length > 1) {
    const turn = turns.get(pool.id) ?? 0;
    turns.set(pool.id, turn + 1);
    const at = turn % members.length;
    members = [...members.slice(at), ...members.slice(0, at)];
  }
  if (pool.strategy === "fastest" && members.length > 1) {
    const speedOf = (member: string): number => {
      const samples = speeds.get(member);
      if (!samples?.length) return Number.POSITIVE_INFINITY;
      return samples.reduce((sum, ms) => sum + ms, 0) / samples.length;
    };
    members = [...members].sort((a, b) => {
      const left = speedOf(a);
      const right = speedOf(b);
      return left === right ? 0 : left - right;
    });
  }
  if (pool.strategy === "usage" && members.length > 1) {
    members = [...members].sort((a, b) => (usage.get(a) ?? 0) - (usage.get(b) ?? 0));
  }
  if (pool.strategy === "week" && members.length > 1) {
    members = [...members].sort((a, b) => tokensThisWeek(a) - tokensThisWeek(b));
  }
  if (pool.strategy === "weight" && members.length > 1) {
    const weightOf = (member: string): number => {
      const weights = pool.weights ?? {};
      const weight = weights[member];
      return typeof weight === "number" && Number.isFinite(weight) && weight > 0 ? weight : 1;
    };
    members = [...members].sort((a, b) => weightOf(b) - weightOf(a));
  }
  if (pool.strategy === "pace" && members.length > 1) {
    const now = Date.now();
    const rank = (member: string): [number, number] => {
      const state = paceState(pool, member, now);
      if (state === "unset") return [1, 0];
      if (state === "empty") return [2, 0];
      return [0, paceRemaining(pool, member, now) / hoursUntilMonday(new Date(now))];
    };
    members = [...members].sort((a, b) => {
      const left = rank(a);
      const right = rank(b);
      if (left[0] !== right[0]) return left[0] - right[0];
      if (left[0] === 0 && left[1] !== right[1]) return right[1] - left[1];
      return 0;
    });
  }
  const preferred = members[0];
  let reason = strategyReason(pool.strategy);
  let pinned: string | undefined;
  let fromIntent = false;
  if (sessionId) {
    pinned = sticky.get(name + "\n" + sessionId);
    if (pinned && members.includes(pinned)) {
      members = [pinned, ...members.filter(member => member !== pinned)];
      reason = "这个会话继续用刚才成功的来源";
    }
  }
  if (intentMember && members.includes(intentMember)) {
    members = [intentMember, ...members.filter(member => member !== intentMember)];
    pinned = intentMember;
    fromIntent = true;
    reason = "按你写的意图，先试对应的来源";
  }
  if (pool.pin === "strict" && sessionId) {
    const fixed = sticky.get(name + "\n" + sessionId);
    if (fixed && members.includes(fixed)) {
      members = [fixed];
      pinned = fixed;
      fromIntent = false;
      reason = "这个会话固定使用刚才成功的来源，失败也不换";
    }
  }
  const now = Date.now();
  const fresh = members.filter(m => (resting.get(m) ?? 0) <= now);
  const ordered = [...fresh, ...members.filter(m => (resting.get(m) ?? 0) > now)];
  if (ordered[0] && ordered[0] !== members[0]) {
    reason = fromIntent && members[0] === intentMember
      ? "按你写的意图选的来源正在休息，先试下一个"
      : pinned && members[0] === pinned
      ? "刚才的来源正在休息，先试下一个"
      : strategyReason(pool.strategy) + "；排在最前的正在休息，先试下一个";
  } else if (preferred && ordered[0] && ordered[0] !== preferred && !(pinned && ordered[0] === pinned)) {
    reason = strategyReason(pool.strategy);
  }
  if (pool.strategy === "pace" && ordered[0] && reason === strategyReason("pace")) reason = paceReason(pool, ordered[0]);
  const flat: string[] = [];
  for (const member of ordered) {
    const concrete = materialize(member, requested);
    if (!concrete) continue;
    if (!isPoolName(concrete)) { flat.push(concrete); continue; }
    const inner = poolChoice(store, concrete, sessionId, requested, [...stack, pool.id]);
    if (inner) flat.push(...inner.members);
  }
  return { members: flat, reason };
}

/** The members to try for one request, in order; undefined when the name is not a pool. */
export function poolMembers(store: Store, name: string, sessionId?: string, requested?: string): string[] | undefined {
  return poolChoice(store, name, sessionId, requested)?.members;
}

/** Forget which members are resting, the latency and usage samples, and which member a session was keeping. */
export function clearRest(): void {
  resting.clear();
  speeds.clear();
  usage.clear();
  weekUsage.clear();
  sticky.clear();
}

/** Remember one successful pool attempt. Failures are not samples. */
export function recordSpeed(member: string, ms: number): void {
  if (!member.includes("/") || !Number.isFinite(ms) || ms < 0) return;
  const samples = speeds.get(member) ?? [];
  samples.push(ms);
  while (samples.length > SPEED_SAMPLES) samples.shift();
  speeds.set(member, samples);
}

/** Remember tokens from one successful pool attempt. A call with no reported tokens still counts as one. */
export function recordUsage(member: string, tokens: number, at = Date.now()): void {
  if (!member.includes("/")) return;
  const added = Number.isFinite(tokens) && tokens > 0 ? tokens : 1;
  usage.set(member, (usage.get(member) ?? 0) + added);
  const when = Number.isFinite(at) ? at : Date.now();
  const samples = weekUsage.get(member) ?? [];
  samples.push({ at: when, tokens: added });
  weekUsage.set(member, samples);
}

function startOfThisWeek(now = new Date()): number {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = day.getDay();
  day.setDate(day.getDate() - (weekday === 0 ? 6 : weekday - 1));
  return day.getTime();
}

function tokensThisWeek(member: string, now = Date.now()): number {
  const start = startOfThisWeek(new Date(now));
  const samples = (weekUsage.get(member) ?? []).filter(sample => sample.at >= start);
  weekUsage.set(member, samples);
  return samples.reduce((sum, sample) => sum + sample.tokens, 0);
}

function hoursUntilMonday(now = new Date()): number {
  const next = new Date(startOfThisWeek(now));
  next.setDate(next.getDate() + 7);
  return Math.max((next.getTime() - now.getTime()) / 3_600_000, 1 / 60);
}

function paceRemaining(pool: Pool, member: string, now = Date.now()): number {
  const budget = pool.pace?.[member];
  if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0) return 0;
  return Math.max(0, budget - tokensThisWeek(member, now));
}

function paceState(pool: Pool, member: string, now = Date.now()): "open" | "empty" | "unset" {
  const budget = pool.pace?.[member];
  if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0) return "unset";
  return paceRemaining(pool, member, now) > 0 ? "open" : "empty";
}

function paceReason(pool: Pool, member: string): string {
  const state = paceState(pool, member);
  if (state === "open") return strategyReason("pace");
  if (state === "unset" && pool.members.some(item => paceState(pool, item) === "empty")) {
    return "按你设的本周额度，填写了额度的来源这周都用完了，先试没填额度的";
  }
  if (state === "unset") return "按你设的本周额度，还没有来源填额度，先按原来的顺序";
  return "按你设的本周额度，填写了额度的来源这周都用完了";
}

/** Remember which member answered this session, so the next request can reuse it. */
export function rememberSessionMember(poolName: string, sessionId: string, member: string): void {
  if (!poolName || !sessionId || !member.includes("/")) return;
  sticky.set(poolName + "\n" + sessionId, member);
}

export function markFailed(member: string): void {
  resting.set(member, Date.now() + REST_MS);
}

/** The thinking levels every member has: the pool can only promise what all of them can do. */
export function poolEfforts(store: Store, pool: Pool): string[] {
  const lists = liveMembers(store, pool).map(member => {
    const slash = member.indexOf("/");
    const provider = store.provider(member.slice(0, slash));
    return provider ? modelEfforts(provider, member.slice(slash + 1)) : [];
  });
  if (!lists.length) return [];
  return lists[0]!.filter(level => lists.every(l => l.includes(level)));
}

/** A failure the next member might not have: it is down, limited, or does not accept the key. */
function retriable(status: number): boolean {
  return status === 429 || status === 401 || status === 403 || status >= 500;
}

/**
 * Stands in for the response while one member is tried. If the member answers with a retriable
 * failure before anything was sent and another member remains, the whole attempt is discarded;
 * otherwise it passes straight through to the real response (streams included).
 */
class Gate extends Writable {
  retry = false;
  statusCode = 200;
  headersSent = false;
  private discard = false;
  private readonly real: ServerResponse;
  private readonly canRetry: boolean;

  constructor(real: ServerResponse, canRetry: boolean) {
    super();
    this.real = real;
    this.canRetry = canRetry;
    real.on("close", () => this.emit("close"));
  }

  writeHead(status: number, headers?: Record<string, string>): this {
    this.statusCode = status;
    this.headersSent = true;
    if (this.canRetry && retriable(status)) this.discard = true;
    else this.real.writeHead(status, headers);
    this.retry = this.discard;
    return this;
  }

  override _write(chunk: Buffer, _enc: BufferEncoding, cb: (error?: Error | null) => void): void {
    if (this.discard) { cb(); return; }
    if (!this.real.headersSent) this.real.writeHead(this.statusCode);
    this.real.write(chunk, cb);
  }

  override _final(cb: (error?: Error | null) => void): void {
    if (!this.discard) this.real.end();
    cb();
  }
}

/** Runs one request against a pool's members in turn. Anything that is not a pool runs once, as it is. */
export interface PoolContext {
  /** Which pool and which try this is, for the log. */
  pool: string;
  attempt: number;
  attempts: number;
  /** Why this ordering was chosen. No source name, key, or token. */
  reason?: string;
}

export async function runWithPool(
  store: Store, exposed: string | undefined, res: ServerResponse,
  attempt: (res: ServerResponse, member: string | undefined, ctx?: PoolContext) => Promise<void>,
  sessionId?: string,
  requested?: string,
  intentMember?: string,
): Promise<void> {
  const choice = exposed ? poolChoice(store, exposed, sessionId, requested, [], intentMember) : undefined;
  const members = choice?.members;
  if (!members?.length) { await attempt(res, undefined); return; }
  for (let i = 0; i < members.length; i++) {
    const gate = new Gate(res, i < members.length - 1);
    const settled = new Promise<void>(resolve => { gate.once("finish", resolve); gate.once("close", resolve); });
    await attempt(gate as unknown as ServerResponse, members[i], { pool: exposed!, attempt: i + 1, attempts: members.length, reason: choice?.reason });
    await settled;
    if (!gate.retry) return;
    markFailed(members[i]!);
  }
}

/** The model a request body names, with Claude Code's picker ids decoded. */
export function modelOfBody(rawBody: string): string | undefined {
  try {
    const m = (JSON.parse(rawBody) as { model?: unknown }).model;
    return typeof m === "string" ? (fromClaudeModelId(m) ?? m) : undefined;
  } catch {
    return undefined;
  }
}

/** The same body for another model. */
export function withModel(rawBody: string, model: string): string {
  try {
    return JSON.stringify({ ...(JSON.parse(rawBody) as Record<string, unknown>), model });
  } catch {
    return rawBody;
  }
}
