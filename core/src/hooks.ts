import type { Store } from "./store.ts";
import type { RequestHook } from "./types.ts";
import { augmentedPreface } from "./instructions.ts";

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map(part => {
    if (typeof part === "string") return part;
    if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") return (part as { text: string }).text;
    return "";
  }).filter(Boolean).join("\n");
}

/** User-authored text only, so a saved instruction cannot trigger its own hook. */
export function userText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as Record<string, unknown>;
  const chunks: string[] = [];
  const from = (list: unknown, role: (item: Record<string, unknown>) => boolean, field: string) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (!role(record)) continue;
      chunks.push(textOf(record[field]));
    }
  };
  from(record.messages, item => item.role === "user", "content");
  if (typeof record.input === "string") chunks.push(record.input);
  from(record.input, item => item.role === "user", "content");
  from(record.contents, item => item.role !== "model", "parts");
  return chunks.filter(Boolean).join("\n");
}

export function hooksFor(store: Store, harness: string): RequestHook[] {
  const wanted = new Set(store.prefs(harness).hookIds ?? []);
  return store.hooks().filter(item => wanted.has(item.id));
}

export function hookEffect(hooks: readonly RequestHook[], text: string): { block?: string; note: string } {
  const notes: string[] = [];
  for (const hook of hooks) {
    if (!hook.match || !text.includes(hook.match)) continue;
    if (hook.action === "block") return { block: hook.name, note: "" };
    if (hook.note?.trim()) notes.push(hook.note.trim());
  }
  return { note: notes.join("\n\n") };
}

/** Standing preface plus any matching notes. A block means do not send. */
export function requestPreface(store: Store, harness: string, body: unknown): { block?: string; text: string } {
  const effect = hookEffect(hooksFor(store, harness), userText(body));
  return { ...(effect.block ? { block: effect.block } : {}), text: [augmentedPreface(store, harness), effect.note].filter(Boolean).join("\n\n") };
}
