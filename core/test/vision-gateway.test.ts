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
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let relay: Awaited<ReturnType<typeof startMockRelay>>;
let server: Server;
let port: number;
let providerId = "";

before(async () => {
  relay = await startMockRelay(0, { apiKey: "relay-key" });
  port = await new Promise<number>(resolve => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const found = (probe.address() as { port: number }).port;
      probe.close(() => resolve(found));
    });
  });
  server = createEasySwitchServer({ store: new Store(mkdtempSync(join(tmpdir(), "es-vision-"))), secrets: createSecretStore(), port });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  const added = await fetch(`http://127.0.0.1:${port}/api/providers`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-easyswitch": "1" },
    body: JSON.stringify({ name: "mock-relay", baseUrl: relay.baseUrl, apiKey: "relay-key" }),
  });
  providerId = ((await added.json()) as { id: string }).id;
});

after(() => {
  server.closeAllConnections();
  server.close();
  relay.server.closeAllConnections();
  relay.server.close();
});

const api = (path: string, method: string, body?: Json) => fetch(`http://127.0.0.1:${port}${path}`, {
  method,
  headers: { "content-type": "application/json", "x-easyswitch": "1" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

const ask = (model: string) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer es-session-codex-vision" },
  body: JSON.stringify({ model, messages: [{ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image_url: { url: png } }] }] }),
});

test("an unmarked model still receives the image", async () => {
  const before = relay.requests.length;
  const response = await ask(`${providerId}/mock-coder`);
  assert.equal(response.status, 200);
  assert.equal(relay.requests.length, before + 1);
  assert.match(JSON.stringify(relay.requests[before]), /image_url/);
});

test("a listed text model gets a description instead of the image", async () => {
  const saved = await api("/api/settings", "PUT", { visionModel: `${providerId}/mock-mini`, blindModels: [`${providerId}/mock-coder`] });
  assert.equal(saved.status, 200);
  const before = relay.requests.length;
  const response = await ask(`${providerId}/mock-coder`);
  assert.equal(response.status, 200);
  assert.equal(relay.requests.length, before + 2);
  const vision = relay.requests[before] as Json;
  const main = relay.requests[before + 1] as Json;
  assert.equal(vision.model, "mock-mini");
  assert.match(JSON.stringify(vision), /image_url/);
  assert.equal(main.model, "mock-coder");
  const forwarded = JSON.stringify(main);
  assert.doesNotMatch(forwarded, /image_url|iVBORw0KGgo/);
  assert.match(forwarded, /图片说明：Hello from the mock relay/);
});

test("a vision model name has to name a saved source", async () => {
  const bad = await api("/api/settings", "PUT", { visionModel: "missing/gpt-4o" });
  assert.equal(bad.status, 400);
});
