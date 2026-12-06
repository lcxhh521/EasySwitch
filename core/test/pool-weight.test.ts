import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, markFailed, poolMembers } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

test("weight tries the heavier source first and treats a missing weight as 1", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-weight-")));
  for (const id of ["light", "heavy", "plain"]) store.upsertProvider(provider(id));
  store.upsertPool({
    id: "w", name: "W", strategy: "weight",
    members: ["light/m", "heavy/m", "plain/m"],
    weights: { "light/m": 1, "heavy/m": 5 },
    createdAt: new Date().toISOString(),
  });
  assert.deepEqual(poolMembers(store, "pool/w"), ["heavy/m", "light/m", "plain/m"]);
  markFailed("heavy/m");
  assert.deepEqual(poolMembers(store, "pool/w"), ["light/m", "plain/m", "heavy/m"]);
});
