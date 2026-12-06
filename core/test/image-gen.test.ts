import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generateImage, imagesUrl } from "../src/image-gen.ts";
import { createSecretStore } from "../src/secrets.ts";
import { createEasySwitchServer } from "../src/server.ts";
import { Store } from "../src/store.ts";

process.env.EASYSWITCH_SECRETS = "memory";
const KEY = "img-key-9f3a";
const PROMPT = "es-image-prompt-9f3a";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("image requests stay on the source address and only accept a PNG", async () => {
  assert.equal(imagesUrl("http://127.0.0.1:9/v1"), "http://127.0.0.1:9/v1/images/generations");
  assert.throws(() => imagesUrl("http://user:secret@127.0.0.1:9/v1"), /image failed/);
  let seen: { authorization?: string; body?: unknown } | undefined;
  const bytes = await generateImage("http://127.0.0.1:9/v1", KEY, "img", PROMPT, async (_url, init) => {
    seen = { authorization: (init?.headers as { authorization?: string }).authorization, body: JSON.parse(String(init?.body)) };
    return new Response(JSON.stringify({ data: [{ b64_json: PNG, revised_prompt: PROMPT }] }), { status: 200 });
  });
  assert.equal(bytes.subarray(0, 4).toString("hex"), "89504e47");
  assert.equal(seen?.authorization, `Bearer ${KEY}`);
  assert.deepEqual(seen?.body, { model: "img", prompt: PROMPT, n: 1, size: "1024x1024", response_format: "b64_json" });
  await assert.rejects(() => generateImage("http://127.0.0.1:9/v1", KEY, "img", "", async () => { throw new Error("no"); }), /1-1000/);
  await assert.rejects(() => generateImage("http://127.0.0.1:9/v1", KEY, "img", "x", async () => new Response(JSON.stringify({ data: [{ url: "https://example.com/a.png" }] }), { status: 200 })), /image failed/);
});

test("generate_image saves one PNG and does not store the prompt or key", async () => {
  const seen: Array<{ url?: string; authorization?: string; body?: unknown }> = [];
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    seen.push({ url: req.url ?? "", authorization: req.headers.authorization, body: raw ? JSON.parse(raw) : {} });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify((req.url ?? "").includes("images/generations") ? { data: [{ b64_json: PNG }] } : { data: [{ id: "img" }] }));
  });
  const upstreamPort = await listen(upstream);
  const dir = mkdtempSync(join(tmpdir(), "es-image-"));
  const port = await reservePort();
  const server = createEasySwitchServer({ store: new Store(dir), secrets: createSecretStore(), port });
  await listen(server, port);
  try {
    const headers = { "content-type": "application/json", "x-easyswitch": "1" };
    const created = await (await fetch(`http://127.0.0.1:${port}/api/providers`, {
      method: "POST", headers, body: JSON.stringify({ name: "img", baseUrl: `http://127.0.0.1:${upstreamPort}/v1`, apiKey: KEY }),
    })).json() as { id: string };
    const rpc = (body: unknown) => fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer es-session-image" }, body: JSON.stringify(body),
    });
    const names = async () => ((await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(tool => tool.name);
    assert.equal((await names()).includes("generate_image"), false);
    const bad = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ imageModel: "not a model" }) });
    assert.equal(bad.status, 400);
    const saved = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ imageGen: true, imageModel: `${created.id}/img` }) });
    assert.equal(saved.status, 200);
    assert.equal((await names()).includes("generate_image"), true);
    const answer = (await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "generate_image", arguments: { prompt: PROMPT } } })).json()) as { result: { content: Array<{ text: string }> } };
    const path = answer.result.content[0]!.text.replace("Saved one PNG at ", "");
    assert.equal(readFileSync(path).subarray(0, 4).toString("hex"), "89504e47");
    assert.equal(path.startsWith(join(dir, "images")), true);
    const imageCall = seen.find(item => (item.url ?? "").includes("images/generations"));
    assert.equal(imageCall?.authorization, `Bearer ${KEY}`);
    assert.equal((imageCall?.body as { prompt?: string }).prompt, PROMPT);
    const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).text();
    assert.equal(state.includes(PROMPT), false);
    assert.equal(state.includes(KEY), false);
    assert.equal(readFileSync(join(dir, "state.json"), "utf8").includes(PROMPT), false);
    await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ imageGen: false }) });
    assert.equal((await names()).includes("generate_image"), false);
  } finally {
    server.closeAllConnections();
    server.close();
    upstream.closeAllConnections();
    upstream.close();
  }
});

function reservePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const found = (probe.address() as { port: number }).port;
      probe.close(() => resolve(found));
    });
  });
}

function listen(server: Server, port = 0): Promise<number> {
  return new Promise(resolve => {
    server.listen(port, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
  });
}
