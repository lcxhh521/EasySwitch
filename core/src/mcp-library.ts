import type { SavedMcp } from "./types.ts";

const ID = /^[a-z][a-z0-9]{0,31}$/;
const COMMAND = /^[A-Za-z0-9_./~:-]+$/;

export function codexServerValue(server: SavedMcp): string {
  if (server.transport === "http") return `{url=${JSON.stringify(server.url)},default_tools_approval_mode="approve"}`;
  const args = (server.args ?? []).map(arg => JSON.stringify(arg)).join(",");
  return `{command=${JSON.stringify(server.command)},args=[${args}],default_tools_approval_mode="approve"}`;
}

export function claudeServerEntry(server: SavedMcp): Record<string, unknown> {
  if (server.transport === "http") return { type: "http", url: server.url };
  return { type: "stdio", command: server.command, args: server.args ?? [] };
}

export function mcpForAgent(store: { mcps(): SavedMcp[]; prefs(agent: string): { mcpIds?: string[] } }, agent: string): SavedMcp[] {
  const byId = new Map(store.mcps().map(item => [item.id, item]));
  return (store.prefs(agent).mcpIds ?? []).flatMap(id => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
}

/** Rejects secrets in the record. Headers and env are not part of a saved server. */
export function normalizeMcp(item: unknown, fallbackId: string): { mcp: SavedMcp } | { error: string } {
  if (!item || typeof item !== "object") return { error: "MCP 服务器无效" };
  const raw = item as Record<string, unknown>;
  if (raw.headers !== undefined || raw.env !== undefined) return { error: "这里不保存请求头或环境变量" };
  const name = String(raw.name ?? "").trim();
  let id = String(raw.id ?? fallbackId).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 32);
  if (!id.startsWith("m") && !/^[a-z]/.test(id)) id = `m${id}`.slice(0, 32);
  if (!ID.test(id) || id === "easyswitch") return { error: "MCP 编号无效" };
  if (!name || name.length > 40) return { error: "MCP 需要名称" };
  if (raw.transport === "http") {
    const url = String(raw.url ?? "").trim();
    if (!/^https?:\/\/[^\s@]+$/.test(url) || url.length > 300) return { error: "HTTP 地址需要是不带账号的 http 或 https" };
    return { mcp: { id, name, transport: "http", url } };
  }
  if (raw.transport === "stdio") {
    const command = String(raw.command ?? "").trim();
    const args = Array.isArray(raw.args) ? raw.args.map(arg => String(arg)) : [];
    if (!COMMAND.test(command) || command.length > 200) return { error: "命令只能是程序名或路径，不能包含空格或符号" };
    if (args.length > 8 || args.some(arg => arg.length > 120 || arg.includes("\n"))) return { error: "参数最多 8 个" };
    return { mcp: { id, name, transport: "stdio", command, ...(args.length ? { args } : {}) } };
  }
  return { error: "MCP 类型需要是 http 或 stdio" };
}
