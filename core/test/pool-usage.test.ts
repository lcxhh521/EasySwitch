import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, markFailed, poolMembers, recordUsage } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

test("usage tries the lightly used source first and an unused one ahead of it", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-usage-")));
  for (const id of ["heavy", "light", "fresh"]) store.upsertProvider(provider(id));
  store.upsertPool({
    id: "use", name: "Use", strategy: "usage",
    members: ["heavy/m", "light/m", "fresh/m"], createdAt: new Date().toISOString(),
  });
  assert.deepEqual(poolMembers(store, "pool/use"), ["heavy/m", "light/m", "fresh/m"]);
  recordUsage("heavy/m", 500);
  recordUsage("light/m", 40);
  recordUsage("light/m", 10);
  assert.deepEqual(poolMembers(store, "pool/use"), ["fresh/m", "light/m", "heavy/m"]);
  recordUsage("fresh/m", 0);
  assert.deepEqual(poolMembers(store, "pool/use"), ["fresh/m", "light/m", "heavy/m"]);
  recordUsage("nope", 1);
  assert.deepEqual(poolMembers(store, "pool/use"), ["fresh/m", "light/m", "heavy/m"]);
});

test("a resting member stays last even when it has been used the least", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-usage-rest-")));
  for (const id of ["heavy", "light"]) store.upsertProvider(provider(id));
  store.upsertPool({
    id: "use", name: "Use", strategy: "usage",
    members: ["heavy/m", "light/m"], createdAt: new Date().toISOString(),
  });
  recordUsage("heavy/m", 100);
  markFailed("light/m");
  assert.deepEqual(poolMembers(store, "pool/use"), ["heavy/m", "light/m"]);
});
