import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { exportOtlp, otlpLogPayload, otlpUrlAllowed } from "../src/otlp.ts";
import type { GatewayLogEntry } from "../src/types.ts";

const entry: GatewayLogEntry = {
  at: "2026-12-07T00:00:00.000Z",
  model: "relay/coder",
  providerId: "relay",
  route: "chat-translate",
  harness: "codex",
  status: 200,
  ms: 12,
  inputTokens: 3,
  outputTokens: 4,
  keyId: "key-secret",
  note: "user said pong",
  dropped: ["tool:web_search"],
};

test("an OTLP record keeps usage numbers and drops secrets", async () => {
  assert.equal(otlpUrlAllowed("http://user:secret@127.0.0.1/v1/logs"), false);
  assert.equal(otlpUrlAllowed("http://127.0.0.1:9/v1/logs"), true);
  const body = JSON.stringify(otlpLogPayload(entry));
  assert.match(body, /relay\/coder/);
  assert.match(body, /input_tokens/);
  assert.equal(body.includes("key-secret"), false);
  assert.equal(body.includes("pong"), false);
  assert.equal(body.includes("web_search"), false);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => { seen.push(raw); res.writeHead(200); res.end(); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await exportOtlp(`http://127.0.0.1:${port}/v1/logs`, entry);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.includes("key-secret"), false);
  server.close();
});
