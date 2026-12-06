import assert from "node:assert/strict";
import { test } from "node:test";
import { isKeyFailure, keyRetryNote, markResult, pick, pickChoice, withKey } from "../src/keypool.ts";
import { Store } from "../src/store.ts";
import { createSecretStore } from "../src/secrets.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provider } from "../src/types.ts";

function provider(keys: Array<Record<string, unknown>>): Provider {
  const now = new Date().toISOString();
  return {
    id: "relay", name: "Relay", baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
    keys: keys.map(k => ({ id: (k.id as string) ?? "k", label: (k.label as string) ?? "K", enabled: k.enabled !== false, addedAt: now, ...k })) as Provider["keys"],
  } as Provider;
}

test("the pool rotates round-robin and skips disabled keys", () => {
  const p = provider([{ id: "a" }, { id: "b" }, { id: "c", enabled: false }]);
  const seen = [pick(p)!.id, pick(p)!.id, pick(p)!.id, pick(p)!.id];
  assert.ok(seen.every(id => id === "a" || id === "b"), `only enabled keys are picked: ${seen}`);
  assert.notEqual(seen[0], seen[1], "consecutive picks differ: it rotates");
  assert.notEqual(seen[1], seen[2], "…and alternates");
});

test("a resting key steps aside; when all rest, the least-recently rested still answers", () => {
  const soon = new Date(Date.now() + 60_000).toISOString();
  const p = provider([{ id: "a", restUntil: soon }, { id: "b" }]);
  assert.equal(pick(p)!.id, "b"); // only b is usable
  const sooner = new Date(Date.now() + 1_000).toISOString();
  const allDown = provider([{ id: "a", restUntil: soon }, { id: "b", restUntil: sooner }]);
  assert.ok(["a", "b"].includes(pick(allDown)!.id), "when every key rests, one is still served");
});

test("withKey retries on a key failure but not on other errors", async t => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-keypool-")));
  const secrets = createSecretStore();
  const p = provider([{ id: "a" }, { id: "b" }]);
  store.upsertProvider(p);
  await secrets.set("relay#a", "first");
  await secrets.set("relay#b", "second");

  let recordedKeys: string[] = [];
  const json = (status: number) => new Response(JSON.stringify({ status }), { status });
  const { response, keyId, keyNote } = await withKey(store, secrets, store.provider("relay")!, async (apiKey?: string) => {
    recordedKeys = [...recordedKeys, apiKey as string];
    return apiKey === "first" ? json(429) : json(200);
  });
  assert.ok(!(response instanceof Error) && response.status === 200);
  assert.deepEqual(recordedKeys, ["first", "second"], "the failed key is retried with the next one");
  assert.equal(keyId, "b");
  assert.equal(keyNote, "上一把 Key 被限流，已经换下一把");
  assert.doesNotMatch(keyNote, /first|second|relay/);
  // The 429 key rests, with a reason the console can show.
  const rested = store.provider("relay")!.keys!.find(k => k.id === "a")!;
  assert.ok(rested.restUntil && rested.lastError?.reason);

  recordedKeys = [];
  await withKey(store, secrets, store.provider("relay")!, async apiKey => {
    recordedKeys = [...recordedKeys, apiKey as string];
    return json(500); // not the key's fault: no second call
  });
  assert.equal(recordedKeys.length, 1);

  recordedKeys = [];
  await withKey(store, secrets, store.provider("relay")!, async (apiKey?: string) => {
    recordedKeys = [...recordedKeys, apiKey ?? "(none)"];
    return new Error("upstream unreachable");
  });
  assert.equal(recordedKeys.length, 1, "network errors are not retried with another key");
});

test("markResult clears the rest flag when a key works again", async () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-keypool-")));
  const p = provider([{ id: "a", restUntil: new Date(Date.now() + 60_000).toISOString(), lastError: { at: new Date().toISOString(), status: 429, reason: "限流" } }]);
  store.upsertProvider(p);
  await markResult(store, store.provider("relay")!, "a", 200);
  const key = store.provider("relay")!.keys![0]!;
  assert.equal(key.restUntil, undefined);
  assert.equal(key.lastError, undefined);
  assert.ok(!isKeyFailure(500) && isKeyFailure(401) && isKeyFailure(403) && isKeyFailure(429));
});

test("a key choice explains the pool without naming a key", () => {
  const one = provider([{ id: "only" }]);
  one.id = "relay-one";
  assert.equal(pickChoice(one).keyNote, undefined);
  const many = provider([{ id: "a" }, { id: "b" }]);
  many.id = "relay-many";
  assert.equal(pickChoice(many).keyNote, "Key 池里有多把可用，这次换到下一把");
  const soon = new Date(Date.now() + 60_000).toISOString();
  const resting = provider([{ id: "a", restUntil: soon }, { id: "b" }]);
  resting.id = "relay-rest";
  assert.equal(pickChoice(resting).key?.id, "b");
  assert.equal(pickChoice(resting).keyNote, "有 Key 正在冷却，这次用了另一把可用的");
  const sooner = new Date(Date.now() + 1_000).toISOString();
  const allDown = provider([{ id: "a", restUntil: soon }, { id: "b", restUntil: sooner }]);
  allDown.id = "relay-all-down";
  const chosen = pickChoice(allDown);
  assert.ok(chosen.key);
  assert.equal(chosen.keyNote, "可用的 Key 都在冷却，这次仍用了冷却结束最早的一把");
  for (const note of [chosen.keyNote, keyRetryNote(401), keyRetryNote(403), keyRetryNote(429)]) {
    assert.doesNotMatch(note ?? "", /only|relay|first|second|#/);
  }
});
