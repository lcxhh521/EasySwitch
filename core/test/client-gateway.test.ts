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
  server = createEasySwitchServer({ store: new Store(mkdtempSync(join(tmpdir(), "es-client-"))), secrets: createSecretStore(), port });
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

const chat = (token?: string) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-abc", ...(token ? { "x-easyswitch-client": token } : {}) },
  body: JSON.stringify({ model: "mock-relay/mock-coder", messages: [{ role: "user", content: "Reply with exactly the word: pong" }] }),
});

test("a client token is counted, limited, and not stored", async () => {
  const created = await fetch(`http://127.0.0.1:${port}/api/clients`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ name: "phone", dailyTokens: 1 }),
  });
  assert.equal(created.status, 200);
  const body = await created.json() as { token: string };
  assert.match(body.token, /^es-client-/);
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).text();
  assert.equal(state.includes(body.token), false);
  assert.equal((await chat()).status, 200);
  assert.equal((await chat("not-a-client")).status, 401);
  assert.equal((await chat(body.token)).status, 200);
  assert.equal((await chat(body.token)).status, 429);
});
