import { createHash } from "node:crypto";

/**
 * A stable id for one augmented launch. It is a short hash of the per-launch
 * token's unique suffix, so logs can group a session without storing the token.
 */
function hashSession(raw: string): string {
  return createHash("sha256").update(raw.toLowerCase()).digest("hex").slice(0, 12);
}

const TOKEN = /^es-session-[a-z0-9]+-([0-9a-f-]{16,})$/i;
const TOKEN_IN_TEXT = /es-session-[a-z0-9]+-([0-9a-f-]{16,})/i;

export function sessionFromAuth(header: string | string[] | undefined): string | undefined {
  const token = String(Array.isArray(header) ? header[0] : header ?? "").replace(/^Bearer /i, "").trim();
  const raw = TOKEN.exec(token)?.[1];
  return raw ? hashSession(raw) : undefined;
}

/** The same id when the launch token appears in a process command line. */
export function sessionIdFromText(text: string): string | undefined {
  const raw = TOKEN_IN_TEXT.exec(text)?.[1];
  return raw ? hashSession(raw) : undefined;
}

export function sessionFromHeaders(headers: Record<string, string | string[] | undefined>): string | undefined {
  return sessionFromAuth(headers.authorization)
    ?? sessionFromAuth(headers["x-easyswitch-session"])
    ?? sessionFromAuth(headers["x-goog-api-key"]);
}
