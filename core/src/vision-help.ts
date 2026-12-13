import type { SecretStore } from "./secrets.ts";
import type { Store } from "./store.ts";
import { withKey } from "./keypool.ts";
import { outboundProxy } from "./proxy-fetch.ts";
import { sendChat } from "./upstream-chat.ts";
import { replaceImages, type VisionKind } from "./vision-text.ts";

type Json = Record<string, unknown>;

const memory = new Map<string, { at: number; text: string }>();

function recall(key: string): string | undefined {
  const hit = memory.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > 120_000) {
    memory.delete(key);
    return undefined;
  }
  return hit.text;
}

function remember(key: string, text: string): void {
  if (memory.size > 20) {
    const oldest = memory.keys().next().value;
    if (oldest) memory.delete(oldest);
  }
  memory.set(key, { at: Date.now(), text });
}

export function visionTarget(settings: { visionModel?: string; blindModels?: string[] }, names: string[]): string | undefined {
  const vision = settings.visionModel ?? "";
  if (!vision || names.includes(vision)) return undefined;
  const blind = new Set(settings.blindModels ?? []);
  return names.some(name => blind.has(name)) ? vision : undefined;
}

async function ask(deps: { store: Store; secrets: SecretStore }, vision: string, url: string, signal: AbortSignal): Promise<string> {
  const slash = vision.indexOf("/");
  const provider = deps.store.provider(vision.slice(0, slash));
  const model = vision.slice(slash + 1);
  if (!provider || !model) return "这张图片没能转成文字";
  const key = vision + "\n" + url;
  const saved = recall(key);
  if (saved) return saved;
  const payload = {
    model,
    stream: false,
    messages: [
      { role: "system", content: "你在给一个看不见图片的模型写说明。只写图片里看得到的内容：文字原样抄下，并写界面、颜色和图表。不要发挥。" },
      {
        role: "user",
        content: [
          { type: "text", text: "描述这张图片。" },
          { type: "image_url", image_url: { url } },
        ],
      },
    ],
  };
  const picked = await withKey(deps.store, deps.secrets, provider, (apiKey, keyId) => sendChat(provider, apiKey, payload, signal, outboundProxy(provider, keyId)));
  const response = picked.response;
  if (response instanceof Error || !response.ok) return "这张图片没能转成文字";
  const json = await response.json().catch(() => undefined) as { choices?: Array<{ message?: { content?: unknown } }> } | undefined;
  const content = json?.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content.trim().slice(0, 2000) : "";
  if (!text) return "这张图片没能转成文字";
  remember(key, text);
  return text;
}

/** Replace images only for a model the user marked as unable to see them. Native routes never call this. */
export async function helpBlindModel(
  deps: { store: Store; secrets: SecretStore },
  names: string[],
  body: Json,
  kind: VisionKind,
  signal: AbortSignal,
): Promise<{ body: Json; note?: string }> {
  const vision = visionTarget(deps.store.settings(), names.filter(Boolean));
  if (!vision) return { body };
  const replaced = await replaceImages(body, kind, url => ask(deps, vision, url, signal));
  if (!replaced.count) return { body };
  return { body: replaced.body, note: "已处理 " + replaced.count + " 张图片" };
}
