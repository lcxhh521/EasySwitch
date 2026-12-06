import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { intentChoice, intentIndex, latestUserTurn } from "../src/intent.ts";
import { clearRest, poolChoice, rememberSessionMember } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: new Date().toISOString(),
  } as Provider;
}

function saved(): Store {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-intent-")));
  store.upsertProvider(provider("a"));
  store.upsertProvider(provider("b"));
  store.upsertPool({
    id: "p", name: "P", strategy: "order", members: ["a/m", "b/m"],
    intent: { judge: "a/m", rules: [{ text: "write tests", member: "b/m" }, { text: "a short question", member: "a/m" }] },
    createdAt: new Date().toISOString(),
  });
  return store;
}

test("only a fresh user message is classified", () => {
  assert.equal(latestUserTurn(JSON.stringify({ messages: [{ role: "user", content: "write a test" }] })), "write a test");
  assert.equal(latestUserTurn(JSON.stringify({ messages: [{ role: "user", content: "write a test" }, { role: "tool", content: "ok" }] })), undefined);
  assert.equal(latestUserTurn(JSON.stringify({ messages: [{ role: "user", content: [{ type: "tool_result", text: "ok" }] }] })), undefined);
  assert.equal(intentIndex("2", 2), 1);
  assert.equal(intentIndex("0", 2), undefined);
  assert.equal(intentIndex("none", 2), undefined);
});

test("a judge number puts that member first and a bad answer does not", async () => {
  const store = saved();
  const raw = JSON.stringify({ messages: [{ role: "user", content: "please write a test" }] });
  let seen = "";
  const picked = await intentChoice(store, "pool/p", raw, async (_judge, prompt) => { seen = prompt; return "1"; });
  assert.equal(picked, "b/m");
  assert.match(seen, /write tests/);
  assert.match(seen, /please write a test/);
  const missed = await intentChoice(store, "pool/p", raw, async () => "0");
  assert.equal(missed, undefined);
  let called = false;
  const tool = await intentChoice(store, "pool/p", JSON.stringify({ messages: [{ role: "tool", content: "done" }] }), async () => { called = true; return "1"; });
  assert.equal(tool, undefined);
  assert.equal(called, false);
});

test("an intent choice beats the session pin and does not name the source", () => {
  clearRest();
  const store = saved();
  rememberSessionMember("pool/p", "s1", "a/m");
  const choice = poolChoice(store, "pool/p", "s1", undefined, [], "b/m");
  assert.deepEqual(choice?.members, ["b/m", "a/m"]);
  assert.equal(choice?.reason, "按你写的意图，先试对应的来源");
  assert.doesNotMatch(choice?.reason ?? "", /a\/m|b\/m|write a test/);
});
