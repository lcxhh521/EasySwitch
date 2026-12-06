import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { normalizeProxy, outboundProxy, proxyFetch } from "../src/proxy-fetch.ts";

function listen(server: http.Server): Promise<number> {
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
}

test("proxy urls stay free of secrets and only use http", () => {
  assert.equal(normalizeProxy(""), undefined);
  assert.equal(normalizeProxy("https://127.0.0.1:7890"), undefined);
  assert.equal(normalizeProxy("http://user:pass@127.0.0.1:7890"), undefined);
  assert.equal(normalizeProxy("http://127.0.0.1:7890/path"), "http://127.0.0.1:7890/path");
  assert.equal(outboundProxy({ proxy: "http://127.0.0.1:1", keys: [{ id: "k", proxy: "http://127.0.0.1:2" }] }, "k"), "http://127.0.0.1:2/");
  assert.equal(outboundProxy({ proxy: "http://127.0.0.1:1" }), "http://127.0.0.1:1/");
});

test("an http request goes through the configured proxy", async () => {
  const origin = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end("pong"); });
  const seen: string[] = [];
  const proxy = http.createServer((req, res) => {
    seen.push(req.url ?? "");
    const target = new URL(req.url ?? "");
    const upstream = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    }, up => { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res); });
    req.pipe(upstream);
  });
  const originPort = await listen(origin);
  const proxyPort = await listen(proxy);
  try {
    const response = await proxyFetch(`http://127.0.0.1:${originPort}/v1/chat`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }, `http://127.0.0.1:${proxyPort}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "pong");
    assert.equal(seen[0], `http://127.0.0.1:${originPort}/v1/chat`);
  } finally {
    origin.close();
    proxy.close();
  }
});

test("https calls ask the proxy to connect to the target", async () => {
  const seen: string[] = [];
  const proxy = http.createServer();
  proxy.on("connect", (req, socket) => {
    seen.push(req.url ?? "");
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.end();
  });
  const proxyPort = await listen(proxy);
  try {
    await assert.rejects(proxyFetch("https://example.com/v1/models", { method: "GET", signal: AbortSignal.timeout(2000) }, `http://127.0.0.1:${proxyPort}`));
    assert.equal(seen[0], "example.com:443");
  } finally {
    proxy.close();
  }
});
