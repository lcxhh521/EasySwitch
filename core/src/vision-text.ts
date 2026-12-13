export type VisionKind = "chat" | "anthropic" | "responses";
type Json = Record<string, unknown>;

const MAX_IMAGES = 4;
const MAX_DATA_BYTES = 8 * 1024 * 1024;

export function imageProblem(url: string): string | undefined {
  if (url.startsWith("https://")) return url.length > 2000 ? "这张图片的地址太长" : undefined;
  const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([a-z0-9+/=\r\n]+)$/i.exec(url);
  if (!match || !match[2]) return "这张图片的地址不能用来看图";
  const bytes = Math.floor((match[2].replace(/\s/g, "").length * 3) / 4);
  if (bytes > MAX_DATA_BYTES) return "这张图片太大";
  return undefined;
}

function textPart(kind: VisionKind, text: string): Json {
  if (kind === "responses") return { type: "input_text", text };
  return { type: "text", text };
}

function imageUrl(part: Json, kind: VisionKind): string | undefined {
  if (kind === "chat" && part.type === "image_url") {
    const image = part.image_url;
    if (typeof image === "string") return image;
    if (image && typeof image === "object" && typeof (image as Json).url === "string") return String((image as Json).url);
  }
  if (kind === "anthropic" && part.type === "image") {
    const source = part.source as Json | undefined;
    if (!source) return undefined;
    if (source.type === "url" && typeof source.url === "string") return source.url;
    if (source.type === "base64" && typeof source.data === "string") {
      const mime = typeof source.media_type === "string" ? source.media_type : "image/png";
      return "data:" + mime + ";base64," + source.data;
    }
  }
  if (kind === "responses" && part.type === "input_image" && typeof part.image_url === "string") return part.image_url;
  return undefined;
}

async function fill(parts: Json[], kind: VisionKind, describe: (url: string) => Promise<string>, state: { count: number }): Promise<void> {
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || typeof part !== "object") continue;
    const url = imageUrl(part, kind);
    if (!url) continue;
    if (state.count >= MAX_IMAGES) {
      parts[i] = textPart(kind, "这张图片先不看，一次最多描述 4 张");
      state.count += 1;
      continue;
    }
    const problem = imageProblem(url);
    const text = problem ?? await describe(url);
    parts[i] = textPart(kind, problem ? problem : "图片说明：" + text);
    state.count += 1;
  }
}

export async function replaceImages(body: Json, kind: VisionKind, describe: (url: string) => Promise<string>): Promise<{ body: Json; count: number }> {
  const next = structuredClone(body);
  const state = { count: 0 };
  if (kind === "chat" || kind === "anthropic") {
    const messages = next.messages;
    if (Array.isArray(messages)) {
      for (const message of messages) {
        if (message && typeof message === "object" && Array.isArray((message as Json).content)) await fill((message as Json).content as Json[], kind, describe, state);
      }
    }
  }
  if (kind === "responses" && Array.isArray(next.input)) {
    const input = next.input as Json[];
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      if (!item || typeof item !== "object") continue;
      if (item.type === "input_image") {
        const holder = [item];
        await fill(holder, kind, describe, state);
        input[i] = holder[0] as Json;
      } else if (Array.isArray(item.content)) {
        await fill(item.content as Json[], kind, describe, state);
      }
    }
  }
  return { body: next, count: state.count };
}
