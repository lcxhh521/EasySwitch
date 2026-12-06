import assert from "node:assert/strict";
import test from "node:test";
import { claudeArgs, codexArgs } from "../src/launch.ts";
import { mcpForAgent, normalizeMcp } from "../src/mcp-library.ts";
import type { SavedMcp } from "../src/types.ts";

const http: SavedMcp = { id: "docs", name: "Docs", transport: "http", url: "http://127.0.0.1:9/mcp" };
const stdio: SavedMcp = { id: "local", name: "Local", transport: "stdio", command: "docs-mcp", args: ["--stdio"] };

test("saved MCP servers are launch arguments only", () => {
  const codex = codexArgs(18765, "relay/coder", undefined, undefined, [http, stdio]);
  assert.match(codex.join("\n"), /mcp_servers\.docs=/);
  assert.match(codex.join("\n"), /mcp_servers\.local=/);
  assert.equal(codexArgs(18765, "relay/coder").some(arg => arg.includes("mcp_servers.docs")), false);
  const claude = JSON.parse(claudeArgs({ ANTHROPIC_BASE_URL: "http://127.0.0.1:1" }, { url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer t" } }, [http]).at(-1) ?? "{}") as { mcpServers: Record<string, { url?: string }> };
  assert.equal(claude.mcpServers.easyswitch?.url, "http://127.0.0.1:1/mcp");
  assert.equal(claude.mcpServers.docs?.url, "http://127.0.0.1:9/mcp");
  assert.equal(JSON.stringify(claude).includes("Bearer"), true);
  const selected = mcpForAgent({ mcps: () => [http, stdio], prefs: () => ({ mcpIds: ["missing", "local"] }) }, "codex");
  assert.deepEqual(selected.map(item => item.id), ["local"]);
  assert.equal("error" in normalizeMcp({ name: "X", transport: "http", url: "http://user:secret@127.0.0.1/mcp", headers: { a: "b" } }, "m1"), true);
  assert.equal("error" in normalizeMcp({ name: "X", transport: "stdio", command: "bad;rm" }, "m1"), true);
  const ok = normalizeMcp({ name: "Docs", transport: "http", url: "https://example.com/mcp" }, "m1");
  assert.equal("mcp" in ok && ok.mcp.url, "https://example.com/mcp");
});
