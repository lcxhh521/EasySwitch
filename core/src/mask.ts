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

export function restoreStream(body: ReadableStream<Uint8Array>, vault: readonly (readonly [string, string])[]): ReadableStream<Uint8Array> {
  if (!vault.length) return body;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const tail = Math.max(...vault.map(([token]) => token.length));
  let pending = "";
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      pending = restoreText(pending, vault);
      if (pending.length > tail) {
        controller.enqueue(encoder.encode(pending.slice(0, pending.length - tail)));
        pending = pending.slice(pending.length - tail);
      }
    },
    flush(controller) {
      pending += decoder.decode();
      if (pending) controller.enqueue(encoder.encode(restoreText(pending, vault)));
    },
  }));
}

export async function restoreResponse(response: Response, vault: readonly (readonly [string, string])[]): Promise<Response> {
  if (!vault.length || !response.ok || !response.body) return response;
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) {
    return new Response(restoreStream(response.body, vault), { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  const text = restoreText(await response.text(), vault);
  return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function maskBlockedResponse(): Response {
  return new Response(JSON.stringify({ error: { message: "请求被脱敏规则拦住，没有发出", type: "mask_blocked" } }), {
    status: 400,
    headers: { "content-type": "application/json" },
  });
}
