import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, poolMembers } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

test("a pool tries the members of a pool it contains, and a cycle stops", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-nested-")));
  store.upsertProvider(provider("direct"));
  store.upsertProvider(provider("a"));
  store.upsertProvider(provider("b"));
  const now = new Date().toISOString();
  store.upsertPool({ id: "inner", name: "Inner", strategy: "order", members: ["a/m", "b/m", "pool/outer"], createdAt: now });
  store.upsertPool({ id: "outer", name: "Outer", strategy: "order", members: ["pool/inner", "direct/m", "pool/outer"], createdAt: now });
  assert.deepEqual(poolMembers(store, "pool/outer"), ["a/m", "b/m", "direct/m"]);
  assert.ok(store.catalog().some(model => model.providerId === "pool" && model.model === "outer"));
});
