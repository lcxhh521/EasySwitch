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
  server = createEasySwitchServer({ store: new Store(mkdtempSync(join(tmpdir(), "es-map-"))), secrets: createSecretStore(), port });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  await fetch(`http://127.0.0.1:${port}/api/providers`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ name: "mock-relay", baseUrl: relay.baseUrl, apiKey: "relay-key" }),
  });
  const saved = await fetch(`http://127.0.0.1:${port}/api/model-map`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ maps: [{ from: "fast", to: "mock-relay/mock-coder" }] }),
  });
  assert.equal(saved.status, 200);
});

after(() => {
  server.closeAllConnections();
  server.close();
  relay.server.closeAllConnections();
  relay.server.close();
});

test("an alias is sent as its target and the reply keeps the alias", async () => {
  const before = relay.requests.length;
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-abc" },
    body: JSON.stringify({ model: "fast", messages: [{ role: "user", content: "Reply with exactly the word: pong" }] }),
  });
  assert.equal(response.status, 200);
  const json = await response.json() as { model?: string };
  assert.equal(json.model, "fast");
  assert.equal((relay.requests[before] as Json).model, "mock-coder");
  const stream = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-abc" },
    body: JSON.stringify({ model: "fast", stream: true, messages: [{ role: "user", content: "Reply with exactly the word: pong" }] }),
  });
  assert.equal(stream.status, 200);
  const text = await stream.text();
  assert.match(text, /"model":"fast"/);
  assert.doesNotMatch(text, /"model":"mock-coder"/);
  assert.equal((relay.requests[before + 1] as Json).model, "mock-coder");
  const rejected = await fetch(`http://127.0.0.1:${port}/api/model-map`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ maps: [{ from: "fast", to: "missing/model" }] }),
  });
  assert.equal(rejected.status, 400);
});
