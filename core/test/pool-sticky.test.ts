import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearRest, markFailed, poolMembers, rememberSessionMember } from "../src/pools.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

function provider(id: string): Provider {
  const now = new Date().toISOString();
  return {
    id, name: id, baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
}

test("a session keeps the member that already answered it", () => {
  clearRest();
  const store = new Store(mkdtempSync(join(tmpdir(), "es-sticky-")));
  for (const id of ["first", "second"]) store.upsertProvider(provider(id));
  store.upsertPool({
    id: "keep", name: "Keep", strategy: "order",
    members: ["first/m", "second/m"], createdAt: new Date().toISOString(),
  });
  assert.deepEqual(poolMembers(store, "pool/keep", "session-a"), ["first/m", "second/m"]);
  rememberSessionMember("pool/keep", "session-a", "second/m");
  assert.deepEqual(poolMembers(store, "pool/keep", "session-a"), ["second/m", "first/m"]);
  assert.deepEqual(poolMembers(store, "pool/keep", "session-b"), ["first/m", "second/m"]);
  markFailed("second/m");
  assert.deepEqual(poolMembers(store, "pool/keep", "session-a"), ["first/m", "second/m"]);
});
