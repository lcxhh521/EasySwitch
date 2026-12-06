import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, routeModel } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["fixed"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

test("an exclusive name beats another pool's broader pattern", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-exclusive-")));
  store.upsertProvider(provider("relay"));
  store.upsertProvider(provider("other"));
  const now = new Date().toISOString();
  store.upsertPool({ id: "wide", name: "Wide", strategy: "order", members: ["relay/*", "other/fixed"], pattern: "claude-*", createdAt: now });
  store.upsertPool({ id: "opus", name: "Opus", strategy: "order", members: ["other/*", "relay/fixed"], exclusive: ["claude-opus", "claude-opus-*"], createdAt: now });
  assert.equal(routeModel(store, "claude-haiku").exposed, "pool/wide");
  assert.equal(routeModel(store, "claude-opus").exposed, "pool/opus");
  assert.equal(routeModel(store, "claude-opus-4").exposed, "pool/opus");
  assert.deepEqual(routeModel(store, "relay/gpt"), { exposed: "relay/gpt" });
});
