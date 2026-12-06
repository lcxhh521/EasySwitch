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
  server = createEasySwitchServer({ store: new Store(mkdtempSync(join(tmpdir(), "es-think-"))), secrets: createSecretStore(), port });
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

const post = (body: unknown) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-abc" },
  body: JSON.stringify(body),
});

test("a strip setting removes think tags from a chat reply and a stream", async () => {
  const saved = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ think: "strip" }),
  });
  assert.equal(saved.status, 200);
  const response = await post({ model: "mock-relay/mock-coder", messages: [{ role: "user", content: "think-tag" }] });
  assert.equal(response.status, 200);
  const json = await response.json() as { choices: Array<{ message: { content: string } }> };
  assert.equal(json.choices[0]?.message.content, "Before  after");
  const stream = await post({ model: "mock-relay/mock-coder", stream: true, messages: [{ role: "user", content: "think-tag" }] });
  const text = await stream.text();
  const visible = [...text.matchAll(/"content":"((?:\\.|[^"\\])*)"/g)].map(match => JSON.parse(`"${match[1]}"`)).join("");
  assert.equal(visible, "Before  after");
  assert.equal(text.includes("secret"), false);
});
