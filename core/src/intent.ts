import type { Store } from "./store.ts";
import { poolOf } from "./pools.ts";

export interface IntentRule {
  text: string;
  member: string;
}

export interface PoolIntent {
  /** An added provider/model. It reads one message and answers with a rule number. */
  judge: string;
  rules: IntentRule[];
}

function piece(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const text = (value as { text?: unknown }).text;
  return typeof text === "string" ? text : "";
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return piece(value);
  return value.map(piece).filter(Boolean).join("\n");
}

function toolOnly(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every(part => {
    if (!part || typeof part !== "object") return false;
    const type = (part as { type?: unknown }).type;
    return type === "tool_result" || type === "tool_use" || type === "function_call" || type === "function_call_output";
  });
}

function turnOf(item: unknown): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const record = item as { role?: unknown; type?: unknown; content?: unknown; parts?: unknown; text?: unknown };
  if (record.type === "function_call" || record.type === "function_call_output" || record.type === "tool_result") return undefined;
  if (record.role === "tool" || record.role === "assistant" || record.role === "model") return undefined;
  if (record.role && record.role !== "user") return undefined;
  const content = record.content ?? record.parts ?? record.text;
  if (toolOnly(content)) return undefined;
  const text = textOf(content).trim();
  return text ? text.slice(0, 2000) : undefined;
}

/** The latest user message, only when this request is that message and not a tool result. */
export function latestUserTurn(raw: string): string | undefined {
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return undefined; }
  if (!body || typeof body !== "object") return undefined;
  const record = body as { messages?: unknown; input?: unknown; contents?: unknown };
  const list = Array.isArray(record.messages) ? record.messages : Array.isArray(record.contents) ? record.contents : Array.isArray(record.input) ? record.input : undefined;
  if (list) return list.length ? turnOf(list[list.length - 1]) : undefined;
  if (typeof record.input === "string" && record.input.trim()) return record.input.trim().slice(0, 2000);
  return undefined;
}

export function intentPrompt(rules: readonly { text: string }[], message: string): string {
  const numbered = rules.map((rule, index) => String(index + 1) + ". " + rule.text).join("\n");
  return "Reply with only the number of the one intent that fits the message. If none fits, reply 0.\n" + numbered + "\nMessage:\n" + message;
}

/** A 1-based choice. Anything else, including 0, means no intent matched. */
export function intentIndex(answer: string, count: number): number | undefined {
  const match = answer.match(/\d+/);
  if (!match) return undefined;
  const n = Number(match[0]);
  if (!Number.isInteger(n) || n < 1 || n > count) return undefined;
  return n - 1;
}

export function textOfChat(raw: string): string | undefined {
  try {
    const body = JSON.parse(raw) as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return undefined;
    const text = content.map(piece).join("").trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

/** Which pool member the judge picked. A failure leaves the pool's normal order alone. */
export async function intentChoice(store: Store, exposed: string | undefined, raw: string, ask: (judge: string, prompt: string) => Promise<string | undefined>): Promise<string | undefined> {
  const pool = exposed ? poolOf(store, exposed) : undefined;
  const rules = pool?.intent?.rules ?? [];
  const judge = pool?.intent?.judge;
  if (!pool || !judge || !rules.length) return undefined;
  const message = latestUserTurn(raw);
  if (!message) return undefined;
  let answer: string | undefined;
  try { answer = await ask(judge, intentPrompt(rules, message)); } catch { return undefined; }
  if (!answer) return undefined;
  const index = intentIndex(answer, rules.length);
  const member = index === undefined ? undefined : rules[index]?.member;
  if (!member || !pool.members.includes(member)) return undefined;
  return member;
}
