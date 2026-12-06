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
  server = createEasySwitchServer({ store: new Store(mkdtempSync(join(tmpdir(), "es-hook-gw-"))), secrets: createSecretStore(), port });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  await fetch(`http://127.0.0.1:${port}/api/providers`, {
    method: "POST", headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ name: "mock-relay", baseUrl: relay.baseUrl, apiKey: "relay-key" }),
  });
  await fetch(`http://127.0.0.1:${port}/api/hooks`, {
    method: "PUT", headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ hooks: [{ id: "stop", name: "Stop", match: "production", action: "block" }] }),
  });
  await fetch(`http://127.0.0.1:${port}/api/bindings/codex/hooks`, {
    method: "PUT", headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ ids: ["stop"] }),
  });
});

after(() => {
  server.closeAllConnections(); server.close();
  relay.server.closeAllConnections(); relay.server.close();
});

test("a matching hook stops the request before it leaves", async () => {
  const before = relay.requests.length;
  const blocked = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-abc" },
    body: JSON.stringify({ model: "mock-relay/mock-coder", messages: [{ role: "user", content: "deploy production" }] }),
  });
  assert.equal(blocked.status, 400);
  assert.equal(relay.requests.length, before);
  const allowed = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-abc" },
    body: JSON.stringify({ model: "mock-relay/mock-coder", messages: [{ role: "user", content: "Reply with exactly the word: pong" }] }),
  });
  assert.equal(allowed.status, 200);
});
