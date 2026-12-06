/**
 * One PNG from a source the user already added.
 * The prompt is sent only to that source. It is not written to settings or the gateway log.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const MAX_PROMPT = 1_000;
const MAX_BYTES = 5_000_000;

export function imagesUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("image failed");
  if (url.username || url.password) throw new Error("image failed");
  const path = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
  return new URL("images/generations", `${url.origin}${path}`).toString();
}

export async function generateImage(baseUrl: string, apiKey: string, model: string, prompt: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  const text = prompt.trim();
  if (!text || text.length > MAX_PROMPT) throw new Error("image prompt must be 1-1000 characters");
  if (!apiKey || !model) throw new Error("image failed");
  let response: Response;
  try {
    response = await fetchImpl(imagesUrl(baseUrl), {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: text, n: 1, size: "1024x1024", response_format: "b64_json" }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (error instanceof Error && (error.message === "image failed" || error.message.startsWith("image prompt"))) throw error;
    throw new Error("image failed");
  }
  if (!response.ok) throw new Error(`image failed (${response.status})`);
  const raw = await response.text();
  if (raw.length > 8_000_000) throw new Error("image failed");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("image failed");
  }
  const data = parsed && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data) ? (parsed as { data: unknown[] }).data : [];
  const first = data.find(item => item && typeof item === "object");
  const b64 = first ? String((first as { b64_json?: unknown }).b64_json ?? "").replace(/\s+/g, "") : "";
  if (!b64 || b64.length > 8_000_000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) throw new Error("image failed");
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length < 8 || bytes.length > MAX_BYTES || bytes[0] !== 0x89 || bytes.toString("ascii", 1, 4) !== "PNG") throw new Error("image failed");
  return bytes;
}

export function saveImage(dir: string, bytes: Buffer): string {
  const folder = join(dir, "images");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, `${randomUUID()}.png`);
  writeFileSync(path, bytes, { mode: 0o600 });
  return path;
}

export function imageFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === "image prompt must be 1-1000 characters" || /^image failed \([1-5][0-9]{2}\)$/.test(message)) return message;
  return "image failed";
}
