import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, markFailed, poolMembers, recordSpeed } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

function storeWith(strategy: "order" | "fastest", ids: string[]): Store {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-speed-")));
  for (const id of ids) store.upsertProvider(provider(id));
  store.upsertPool({
    id: "speed", name: "Speed", strategy,
    members: ids.map(id => id + "/m"), createdAt: new Date().toISOString(),
  });
  return store;
}

test("fastest uses recent successes and keeps an unmeasured source after them", () => {
  clearRest();
  const store = storeWith("fastest", ["slow", "fast", "fresh"]);
  assert.deepEqual(poolMembers(store, "pool/speed"), ["slow/m", "fast/m", "fresh/m"]);
  recordSpeed("slow/m", 400);
  recordSpeed("slow/m", 200);
  recordSpeed("fast/m", 50);
  assert.deepEqual(poolMembers(store, "pool/speed"), ["fast/m", "slow/m", "fresh/m"]);
  recordSpeed("fresh/m", 20);
  assert.deepEqual(poolMembers(store, "pool/speed"), ["fresh/m", "fast/m", "slow/m"]);
  recordSpeed("not-a-member", 1);
  recordSpeed("fast/m", Number.NaN);
  assert.deepEqual(poolMembers(store, "pool/speed"), ["fresh/m", "fast/m", "slow/m"]);
});

test("a resting member stays last even when its samples were fastest", () => {
  clearRest();
  const store = storeWith("fastest", ["slow", "fast"]);
  recordSpeed("fast/m", 30);
  recordSpeed("slow/m", 300);
  markFailed("fast/m");
  assert.deepEqual(poolMembers(store, "pool/speed"), ["slow/m", "fast/m"]);
});

test("order and rotate do not consult the speed samples", () => {
  clearRest();
  const store = storeWith("order", ["slow", "fast"]);
  recordSpeed("fast/m", 10);
  recordSpeed("slow/m", 500);
  assert.deepEqual(poolMembers(store, "pool/speed"), ["slow/m", "fast/m"]);
});
