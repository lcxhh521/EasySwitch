import type { GatewayLogEntry } from "./types.ts";

type Attr = { key: string; value: { stringValue: string } | { intValue: string } | { doubleValue: number } };

export function otlpUrlAllowed(url: string): boolean {
  return /^https?:\/\/[^\s@]+$/.test(url) && url.length <= 300;
}

/** A usage record only. No prompt, key, note, or tool name. */
export function otlpLogPayload(entry: GatewayLogEntry): { resourceLogs: unknown[] } {
  const attributes: Attr[] = [];
  const text = (key: string, value: string | undefined) => {
    if (value) attributes.push({ key, value: { stringValue: value } });
  };
  const num = (key: string, value: number | undefined) => {
    if (typeof value === "number" && Number.isFinite(value)) attributes.push({ key, value: { intValue: String(Math.round(value)) } });
  };
  text("model", entry.model);
  text("provider", entry.providerId);
  text("route", entry.route);
  text("harness", entry.harness);
  text("pool", entry.pool);
  num("status", entry.status);
  num("duration_ms", entry.ms);
  num("input_tokens", entry.inputTokens);
  num("output_tokens", entry.outputTokens);
  num("cached_tokens", entry.cachedTokens);
  num("attempt", entry.attempt);
  if (typeof entry.costUsd === "number" && Number.isFinite(entry.costUsd)) attributes.push({ key: "cost_usd", value: { doubleValue: entry.costUsd } });
  return {
    resourceLogs: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: "easyswitch" } }] },
      scopeLogs: [{ scope: { name: "easyswitch.gateway" }, logRecords: [{ timeUnixNano: String(Date.parse(entry.at) * 1_000_000 || Date.now() * 1_000_000), severityText: entry.status >= 400 ? "ERROR" : "INFO", body: { stringValue: "gateway request" }, attributes }] }],
    }],
  };
}

export async function exportOtlp(url: string, entry: GatewayLogEntry): Promise<void> {
  if (!otlpUrlAllowed(url)) return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(otlpLogPayload(entry)), signal: ctrl.signal });
  } catch {
    // A collector that is down does not affect the gateway.
  } finally {
    clearTimeout(timer);
  }
}
