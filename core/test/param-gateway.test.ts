import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createSecretStore } from "../src/secrets.ts";
import { createEasySwitchServer } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { startMockRelay } from "./mock-relay.ts";

process.env.EASYSWITCH_SECRETS = "memory";
type Json = Record<string, unknown>;

let relay: Awaited<ReturnType<typeof startMockRelay>>;
let server: Server;
let port: number;

before(async () => {
  relay = await startMockRelay(0, { apiKey: "relay-key" });
  port = await new Promise<number>(resolve => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const found = (probe.address() as { port: number }).port;
      probe.close(() => resolve(found));
    });
  });
  server = createEasySwitchServer({ store: new Store(mkdtempSync(join(tmpdir(), "es-param-"))), secrets: createSecretStore(), port });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  await fetch(`http://127.0.0.1:${port}/api/providers`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ name: "mock-relay", baseUrl: relay.baseUrl, apiKey: "relay-key" }),
  });
});

after(() => {
  server.closeAllConnections();
  server.close();
  relay.server.closeAllConnections();
  relay.server.close();
});

test("a parameter rule changes the body sent upstream and cannot rewrite auth", async () => {
  const rejected = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ paramRules: [{ path: "authorization", op: "set", value: "nope" }] }),
  });
  assert.equal(rejected.status, 400);
  const saved = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ paramRules: [{ path: "user", op: "set", value: "marked" }, { path: "temperature", op: "delete" }] }),
  });
  assert.equal(saved.status, 200);
  const before = relay.requests.length;
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-abc" },
    body: JSON.stringify({ model: "mock-relay/mock-coder", temperature: 1, messages: [{ role: "user", content: "Reply with exactly the word: pong" }] }),
  });
  assert.equal(response.status, 200);
  const sent = relay.requests[before] as Json;
  assert.equal(sent.user, "marked");
  assert.equal("temperature" in sent, false);
  assert.equal(sent.authorization, undefined);
});
