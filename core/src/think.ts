export type ThinkMode = "keep" | "strip" | "show";

const OPEN = "<think>";
const CLOSE = "</think>";

type Json = Record<string, unknown>;

export function thinkModeOf(value: unknown): ThinkMode {
  return value === "strip" || value === "show" ? value : "keep";
}

/** Removes complete think tags. An unclosed tag at the end is removed too. */
export function stripThink(text: string): string {
  const closed = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const open = closed.indexOf(OPEN);
  return open >= 0 ? closed.slice(0, open) : closed;
}

function holdSuffix(buffer: string, token: string): number {
  const max = Math.min(buffer.length, token.length - 1);
  for (let n = max; n > 0; n -= 1) {
    if (token.startsWith(buffer.slice(buffer.length - n))) return n;
  }
  return 0;
}

/** Streaming view of a reply. `keep` passes text through. */
export class ThinkFilter {
  readonly mode: ThinkMode;
  private buf = "";
  private inThink = false;
  private opened = false;
  private closed = false;
  private sawThink = false;
  private done = false;

  constructor(mode: ThinkMode) {
    this.mode = mode;
  }

  reasoning(delta: string): string {
    if (this.mode !== "show" || !delta || this.sawThink || this.closed) return "";
    if (!this.opened) {
      this.opened = true;
      return `<think>\n${delta}`;
    }
    return delta;
  }

  content(delta: string): string {
    if (this.mode === "keep") return delta;
    if (this.mode === "show") {
      if (delta.includes(OPEN)) this.sawThink = true;
      let prefix = "";
      if (this.opened && !this.closed && !this.sawThink) {
        this.closed = true;
        prefix = "\n</think>\n";
      }
      return prefix + delta;
    }
    this.buf += delta;
    let out = "";
    while (this.buf.length) {
      if (!this.inThink) {
        const at = this.buf.indexOf(OPEN);
        if (at >= 0) {
          out += this.buf.slice(0, at);
          this.buf = this.buf.slice(at + OPEN.length);
          this.inThink = true;
          continue;
        }
        const keep = holdSuffix(this.buf, OPEN);
        out += this.buf.slice(0, this.buf.length - keep);
        this.buf = this.buf.slice(this.buf.length - keep);
        break;
      }
      const at = this.buf.indexOf(CLOSE);
      if (at >= 0) {
        this.buf = this.buf.slice(at + CLOSE.length);
        this.inThink = false;
        continue;
      }
      const keep = holdSuffix(this.buf, CLOSE);
      this.buf = this.buf.slice(this.buf.length - keep);
      break;
    }
    return out;
  }

  finish(): string {
    if (this.done) return "";
    this.done = true;
    if (this.mode === "show") {
      if (this.opened && !this.closed && !this.sawThink) {
        this.closed = true;
        return "\n</think>\n";
      }
      return "";
    }
    if (this.mode !== "strip") return "";
    if (this.inThink) {
      this.buf = "";
      return "";
    }
    const rest = this.buf;
    this.buf = "";
    return rest;
  }
}

export function applyThinkMessage(message: Json, mode: ThinkMode): void {
  if (mode === "keep") return;
  const reasoning = typeof message.reasoning_content === "string"
    ? message.reasoning_content
    : typeof message.reasoning === "string" ? message.reasoning : "";
  if (typeof message.content === "string") {
    if (mode === "strip") message.content = stripThink(message.content);
    else if (reasoning && !message.content.includes(OPEN)) message.content = `<think>\n${reasoning}\n</think>\n${message.content}`;
    return;
  }
  if (Array.isArray(message.content) && mode === "strip") {
    for (const part of message.content) {
      if (part && typeof part === "object" && typeof (part as Json).text === "string") (part as Json).text = stripThink(String((part as Json).text));
    }
    return;
  }
  if ((message.content === null || message.content === undefined) && mode === "show" && reasoning) {
    message.content = `<think>\n${reasoning}\n</think>\n`;
  }
}

export function prepareVisibleDelta(filter: ThinkFilter, chunk: Json): void {
  if (filter.mode === "keep") return;
  const choice = (Array.isArray(chunk.choices) ? chunk.choices[0] : undefined) as Json | undefined;
  const delta = choice?.delta as Json | undefined;
  if (!delta) return;
  const reasoning = typeof delta.reasoning_content === "string"
    ? delta.reasoning_content
    : typeof delta.reasoning === "string" ? delta.reasoning : "";
  const had = typeof delta.content === "string";
  const visible = filter.reasoning(reasoning) + filter.content(had ? String(delta.content) : "");
  if (visible) delta.content = visible;
  else if (had) delta.content = "";
}

export function finishVisibleChunk(filter: ThinkFilter): Json | undefined {
  const tail = filter.finish();
  if (!tail) return undefined;
  return { choices: [{ index: 0, delta: { content: tail } }] };
}
