import type { MaskRule } from "./types.ts";

export type { MaskRule };

export interface MaskResult {
  text: string;
  vault: Array<[string, string]>;
  blocked?: boolean;
}

const tokenFor = (index: number): string => "[[es-" + index + "]]";

/** Replace saved literals. The vault stays in memory for this response only. */
export function maskText(text: string, rules: readonly MaskRule[] | undefined): MaskResult {
  if (!rules?.length || !text) return { text, vault: [] };
  let out = text;
  const vault: Array<[string, string]> = [];
  for (const rule of rules) {
    const find = rule.find;
    if (find.length < 4 || find.includes("[[es-")) continue;
    if (!out.includes(find)) continue;
    if (rule.block) return { text, vault, blocked: true };
    if (rule.redact) {
      out = out.split(find).join("***");
      continue;
    }
    const token = tokenFor(vault.length);
    vault.push([token, find]);
    out = out.split(find).join(token);
  }
  return { text: out, vault };
}

export function restoreText(text: string, vault: readonly (readonly [string, string])[]): string {
  let out = text;
  for (const [token, value] of vault) out = out.split(token).join(value);
  return out;
}

/** Words that stay hidden even when the model writes them back. */
export function redactText(text: string, rules: readonly MaskRule[] | undefined): string {
  if (!rules?.length || !text) return text;
  let out = text;
  for (const rule of rules) {
    if (!rule.redact || rule.find.length < 4 || rule.find.includes("[[es-")) continue;
    if (out.includes(rule.find)) out = out.split(rule.find).join("***");
  }
  return out;
}

export function restoreStream(body: ReadableStream<Uint8Array>, vault: readonly (readonly [string, string])[], rules?: readonly MaskRule[]): ReadableStream<Uint8Array> {
  if (!vault.length && !rules?.some(rule => rule.redact)) return body;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const tail = Math.max(3, ...vault.map(([token]) => token.length), ...((rules ?? []).filter(rule => rule.redact).map(rule => rule.find.length)));
  let pending = "";
  const finish = (value: string) => redactText(restoreText(value, vault), rules);
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      pending = finish(pending);
      if (pending.length > tail) {
        controller.enqueue(encoder.encode(pending.slice(0, pending.length - tail)));
        pending = pending.slice(pending.length - tail);
      }
    },
    flush(controller) {
      pending += decoder.decode();
      if (pending) controller.enqueue(encoder.encode(finish(pending)));
    },
  }));
}

export async function restoreResponse(response: Response, vault: readonly (readonly [string, string])[], rules?: readonly MaskRule[]): Promise<Response> {
  const redacts = rules?.some(rule => rule.redact) ?? false;
  if ((!vault.length && !redacts) || !response.ok || !response.body) return response;
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) {
    return new Response(restoreStream(response.body, vault, rules), { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  const text = redactText(restoreText(await response.text(), vault), rules);
  return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function maskBlockedResponse(): Response {
  return new Response(JSON.stringify({ error: { message: "请求被脱敏规则拦住，没有发出", type: "mask_blocked" } }), {
    status: 400,
    headers: { "content-type": "application/json" },
  });
}
