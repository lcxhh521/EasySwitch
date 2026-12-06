import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, poolChoice, recordUsage } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: new Date().toISOString(),
  } as Provider;
}

function store(): Store {
  const saved = new Store(mkdtempSync(join(tmpdir(), "es-pace-")));
  for (const id of ["a", "b", "c"]) saved.upsertProvider(provider(id));
  return saved;
}

test("pace prefers the member with more of its own weekly budget left", () => {
  clearRest();
  const saved = store();
  const now = Date.now();
  saved.upsertPool({
    id: "pace", name: "Pace", strategy: "pace",
    members: ["a/m", "b/m"],
    pace: { "a/m": 100, "b/m": 1000 },
    createdAt: new Date(now).toISOString(),
  });
  recordUsage("a/m", 10, now);
  recordUsage("b/m", 200, now);
  const choice = poolChoice(saved, "pool/pace");
  assert.deepEqual(choice?.members, ["b/m", "a/m"]);
  assert.match(choice?.reason ?? "", /不是厂商额度/);
  assert.doesNotMatch(choice?.reason ?? "", /a\/m|b\/m/);
});

test("pace ignores tokens recorded before this week", () => {
  clearRest();
  const saved = store();
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = day.getDay();
  day.setDate(day.getDate() - (weekday === 0 ? 6 : weekday - 1));
  saved.upsertPool({
    id: "pace", name: "Pace", strategy: "pace",
    members: ["a/m", "b/m"],
    pace: { "a/m": 100, "b/m": 100 },
    createdAt: now.toISOString(),
  });
  recordUsage("b/m", 90, day.getTime() - 60_000);
  recordUsage("a/m", 40, day.getTime() + 60_000);
  assert.deepEqual(poolChoice(saved, "pool/pace")?.members, ["b/m", "a/m"]);
});

test("a member that used up its weekly budget waits behind one with no budget", () => {
  clearRest();
  const saved = store();
  const now = Date.now();
  saved.upsertPool({
    id: "pace", name: "Pace", strategy: "pace",
    members: ["a/m", "c/m"],
    pace: { "a/m": 10 },
    createdAt: new Date(now).toISOString(),
  });
  recordUsage("a/m", 10, now);
  const choice = poolChoice(saved, "pool/pace");
  assert.deepEqual(choice?.members, ["c/m", "a/m"]);
  assert.match(choice?.reason ?? "", /没填额度/);
});
