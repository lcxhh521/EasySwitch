import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, markFailed, poolChoice, rememberSessionMember } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

function make(strategy: "order" | "weight"): Store {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-reason-")));
  for (const id of ["a", "b"]) store.upsertProvider(provider(id));
  store.upsertPool({
    id: "p", name: "P", strategy,
    members: ["a/m", "b/m"],
    weights: { "b/m": 4 },
    createdAt: new Date().toISOString(),
  });
  return store;
}

test("the choice reason names the rule and not the source", () => {
  clearRest();
  const weighted = poolChoice(make("weight"), "pool/p");
  assert.deepEqual(weighted?.members, ["b/m", "a/m"]);
  assert.equal(weighted?.reason, "按权重，数字更大的先试");
  assert.doesNotMatch(weighted?.reason ?? "", /a\/m|b\/m/);
  const store = make("order");
  rememberSessionMember("pool/p", "s1", "b/m");
  const kept = poolChoice(store, "pool/p", "s1");
  assert.equal(kept?.members[0], "b/m");
  assert.equal(kept?.reason, "这个会话继续用刚才成功的来源");
  markFailed("b/m");
  const rested = poolChoice(store, "pool/p", "s1");
  assert.equal(rested?.members[0], "a/m");
  assert.equal(rested?.reason, "刚才的来源正在休息，先试下一个");
});

test("a strict session pin stays on the same source after it starts resting", () => {
  clearRest();
  const store = make("order");
  const current = store.pool("p");
  assert.ok(current);
  store.upsertPool({ ...current, pin: "strict" });
  assert.equal(poolChoice(store, "pool/p", "s1")?.members.length, 2);
  rememberSessionMember("pool/p", "s1", "b/m");
  markFailed("b/m");
  const fixed = poolChoice(store, "pool/p", "s1");
  assert.deepEqual(fixed?.members, ["b/m"]);
  assert.equal(fixed?.reason, "这个会话固定使用刚才成功的来源，失败也不换");
  assert.equal((fixed?.reason ?? "").includes("b/m"), false);
});
