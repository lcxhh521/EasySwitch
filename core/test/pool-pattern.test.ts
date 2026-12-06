import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, patternMatch, poolMembers, routeModel } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["fixed"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

test("a starred member uses the requested model, and a real provider wins", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-pattern-")));
  store.upsertProvider(provider("relay"));
  store.upsertProvider(provider("other"));
  const now = new Date().toISOString();
  store.upsertPool({ id: "wide", name: "Wide", strategy: "order", members: ["relay/*", "other/fixed"], pattern: "claude-*", createdAt: now });
  store.upsertPool({ id: "narrow", name: "Narrow", strategy: "order", members: ["other/*", "relay/fixed"], pattern: "claude-sonnet*", createdAt: now });
  assert.equal(patternMatch("claude-*", "claude-sonnet"), true);
  assert.equal(patternMatch("claude-*", "gpt-4"), false);
  const broad = routeModel(store, "claude-haiku");
  assert.deepEqual(broad, { exposed: "pool/wide", requested: "claude-haiku" });
  assert.deepEqual(poolMembers(store, broad.exposed, undefined, broad.requested), ["relay/claude-haiku", "other/fixed"]);
  const specific = routeModel(store, "claude-sonnet-4");
  assert.equal(specific.exposed, "pool/narrow");
  assert.deepEqual(poolMembers(store, specific.exposed, undefined, specific.requested), ["other/claude-sonnet-4", "relay/fixed"]);
  assert.deepEqual(routeModel(store, "relay/gpt"), { exposed: "relay/gpt" });
  assert.deepEqual(routeModel(store, "gpt-4"), { exposed: "gpt-4" });
});
