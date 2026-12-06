import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, poolMembers, recordUsage } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: new Date().toISOString(),
  } as Provider;
}

test("a weekly pool ignores tokens recorded before this week", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-week-")));
  store.upsertProvider(provider("a"));
  store.upsertProvider(provider("b"));
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = day.getDay();
  day.setDate(day.getDate() - (weekday === 0 ? 6 : weekday - 1));
  const start = day.getTime();
  store.upsertPool({ id: "weekp", name: "Week", strategy: "week", members: ["b/m", "a/m"], createdAt: now.toISOString() });
  recordUsage("a/m", 100, start - 60_000);
  recordUsage("a/m", 1, start + 60_000);
  recordUsage("b/m", 5, start + 60_000);
  assert.deepEqual(poolMembers(store, "pool/weekp"), ["a/m", "b/m"]);
});
