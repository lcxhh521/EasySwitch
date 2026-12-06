import type { Store } from "./store.ts";
import { skillBlock } from "./skills.ts";
import { subagentBlock } from "./subagents.ts";

type ChatMessage = { role?: string; content?: unknown };

export function instructionText(store: Store, harness: string): string {
  const id = store.prefs(harness).instructionId;
  if (!id) return "";
  return store.instructions().find(item => item.id === id)?.text.trim() ?? "";
}

/** Instruction, then selected skills, then selected subagent roles. */
export function augmentedPreface(store: Store, harness: string): string {
  return [instructionText(store, harness), skillBlock(store, harness), subagentBlock(store, harness)].filter(Boolean).join("\n\n");
}

export function withChatInstruction<T extends { messages?: ChatMessage[] }>(payload: T, text: string): T {
  if (!text || !Array.isArray(payload.messages)) return payload;
  const first = payload.messages[0];
  if (first?.role === "system" && typeof first.content === "string") {
    return { ...payload, messages: [{ ...first, content: text + "\n\n" + first.content }, ...payload.messages.slice(1)] };
  }
  return { ...payload, messages: [{ role: "system", content: text }, ...payload.messages] };
}

export function withResponsesInstruction<T extends { instructions?: unknown }>(body: T, text: string): T {
  if (!text) return body;
  const current = typeof body.instructions === "string" ? body.instructions : "";
  return { ...body, instructions: current ? text + "\n\n" + current : text };
}

export function withMessagesInstruction<T extends { system?: unknown }>(body: T, text: string): T {
  if (!text) return body;
  const system = body.system;
  if (typeof system === "string") return { ...body, system: text + "\n\n" + system };
  if (Array.isArray(system)) return { ...body, system: [{ type: "text", text }, ...system] };
  return { ...body, system: text };
}
