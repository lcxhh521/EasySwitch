import type { IncomingMessage, ServerResponse } from "node:http";
import { sseData } from "./upstream.ts";

/** A client-facing model name sent on as another catalog model. */
export interface ModelMap {
  from: string;
  to: string;
}

/** One exact match. A mapped name is not mapped again. */
export function mappedModel(maps: readonly ModelMap[], asked: string): string {
  return maps.find(item => item.from === asked)?.to ?? asked;
}

export function rememberClientModel(req: IncomingMessage, clientModel?: string): void {
  const carrier = req as IncomingMessage & { esClientModel?: string };
  if (clientModel) carrier.esClientModel = clientModel;
  else delete carrier.esClientModel;
}

export function clientModelOf(req: IncomingMessage): string | undefined {
  const value = (req as IncomingMessage & { esClientModel?: string }).esClientModel;
  return typeof value === "string" && value ? value : undefined;
}

export function restoreModel(json: Record<string, unknown>, clientModel: string): void {
  if (typeof json.model === "string") json.model = clientModel;
}

export function restoreSseData(data: string, clientModel: string): string {
  if (data === "[DONE]") return data;
  try {
    const json = JSON.parse(data) as Record<string, unknown>;
    restoreModel(json, clientModel);
    return JSON.stringify(json);
  } catch {
    return data;
  }
}

/** Replaces the response model, then ends the response. Used only when an alias matched. */
export async function relayMapped(upstream: Response, res: ServerResponse, clientModel: string): Promise<void> {
  if (!upstream.body) { res.end(); return; }
  const type = upstream.headers.get("content-type") ?? "";
  if (!type.includes("event-stream")) {
    const json = await upstream.json().catch(() => undefined) as Record<string, unknown> | undefined;
    if (!json) { res.end(); return; }
    restoreModel(json, clientModel);
    res.end(JSON.stringify(json));
    return;
  }
  for await (const data of sseData(upstream.body)) res.write(`data: ${restoreSseData(data, clientModel)}\n\n`);
  res.end();
}
