import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSecretStore } from "../src/secrets.ts";
import { createEasySwitchServer } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { extractEndpoint, extractWeb, formatExtract, formatSearchHits, searchEndpoint, searchWeb, TAVILY_EXTRACT_URL, TAVILY_SEARCH_URL } from "../src/web-search.ts";

process.env.EASYSWITCH_SECRETS = "memory";
const KEY = "tvly-test-key-9f3a";
const QUERY = "es-query-token-9f3a";

test("search endpoint stays on the official host unless a loopback test URL is given", () => {
  assert.equal(searchEndpoint(undefined), TAVILY_SEARCH_URL);
  assert.equal(searchEndpoint("https://example.com/search"), TAVILY_SEARCH_URL);
  assert.equal(searchEndpoint("https://127.0.0.1:9/search"), TAVILY_SEARCH_URL);
  assert.equal(searchEndpoint("http://user:secret@127.0.0.1:9/search"), TAVILY_SEARCH_URL);
  assert.equal(searchEndpoint("http://127.0.0.1:9/search"), "http://127.0.0.1:9/search");
  assert.equal(extractEndpoint(undefined), TAVILY_EXTRACT_URL);
  assert.equal(extractEndpoint("https://example.com/search"), TAVILY_EXTRACT_URL);
  assert.equal(extractEndpoint("http://127.0.0.1:9/search"), "http://127.0.0.1:9/extract");
});

test("search results keep only a title, link, and short extract", async () => {
  let seen: { authorization?: string; body?: unknown } | undefined;
  const hits = await searchWeb(KEY, QUERY, "http://127.0.0.1", async (_url, init) => {
    seen = { authorization: (init?.headers as { authorization?: string }).authorization, body: JSON.parse(String(init?.body)) };
    return new Response(JSON.stringify({
      query: QUERY,
      answer: "do-not-show",
      results: [
        { title: "Example", url: "https://example.com/a", content: "A short extract" },
        { title: "Bad", url: "javascript:alert(1)", content: "nope" },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.equal(seen?.authorization, `Bearer ${KEY}`);
  assert.deepEqual(seen?.body, { query: QUERY, max_results: 5, search_depth: "basic" });
  const text = formatSearchHits(hits);
  assert.match(text, /Example/);
  assert.equal(text.includes("https://example.com/a"), true);
  assert.match(text, /A short extract/);
  assert.equal(text.includes(QUERY), false);
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes("do-not-show"), false);
  assert.equal(text.includes("javascript:"), false);
  await assert.rejects(() => searchWeb(KEY, "", "http://127.0.0.1", async () => { throw new Error("fetch should not run"); }), /1-400 characters/);
});

test("extract reads one public page and refuses private addresses", async () => {
  let called = false;
  const refuse = async () => { called = true; throw new Error("fetch should not run"); };
  await assert.rejects(() => extractWeb(KEY, "http://127.0.0.1/secret", "http://127.0.0.1", refuse), /public http/);
  await assert.rejects(() => extractWeb(KEY, "https://192.168.1.20/a", "http://127.0.0.1", refuse), /public http/);
  await assert.rejects(() => extractWeb(KEY, "file:///etc/passwd", "http://127.0.0.1", refuse), /public http/);
  assert.equal(called, false);
  let seen: unknown;
  const page = await extractWeb(KEY, "https://example.com/page", "http://127.0.0.1", async (_url, init) => {
    seen = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ results: [{ url: "https://example.com/page", raw_content: "Page text" }], failed_results: [{ error: QUERY }] }), { status: 200 });
  });
  assert.deepEqual(seen, { urls: ["https://example.com/page"], extract_depth: "basic", format: "markdown" });
  const text = formatExtract(page);
  assert.equal(text.includes("Page text"), true);
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes(QUERY), false);
});

test("web search stays off until a key is saved, and neither is written to settings or the log", async () => {
  const requests: Array<{ path?: string; authorization?: string; body?: unknown }> = [];
  let status = 200;
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    requests.push({ path: req.url ?? "", authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
    res.writeHead(status, { "content-type": "application/json" });
    const extract = (req.url ?? "").startsWith("/extract");
    res.end(JSON.stringify(extract
      ? { results: [{ url: "https://example.com/page", raw_content: "Page text" }] }
      : { query: QUERY, results: [{ title: "Example", url: "https://example.com/a", content: "A short extract" }] }));
  });
  const upstreamPort = await listen(upstream);
  const dir = mkdtempSync(join(tmpdir(), "es-search-"));
  const port = await reservePort();
  const server = createEasySwitchServer({ store: new Store(dir), secrets: createSecretStore(), port });
  await listen(server, port);
  const previous = process.env.EASYSWITCH_WEB_SEARCH_URL;
  process.env.EASYSWITCH_WEB_SEARCH_URL = `http://127.0.0.1:${upstreamPort}/search`;
  try {
  const headers = { "content-type": "application/json", "x-easyswitch": "1" };
  const put = (body: unknown) => fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers, body: JSON.stringify(body) });
  const rpc = (body: unknown) => fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer es-session-search" },
    body: JSON.stringify(body),
  });
  const tools = async () => ((await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(tool => tool.name);
  const call = async (query: string) => (await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "web_search", arguments: { query } } })).json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };

  assert.equal((await tools()).includes("web_search"), false);
  const blocked = await put({ webSearch: true, webSearchKey: "bad key" });
  assert.equal(blocked.status, 400);
  assert.equal(existsSync(join(dir, "state.json")) && readFileSync(join(dir, "state.json"), "utf8").includes(KEY), false);

  const saved = await put({ webSearch: true, webSearchKey: KEY });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json() as { webSearch?: boolean; webSearchKey?: string };
  assert.equal(savedBody.webSearch, true);
  assert.equal(savedBody.webSearchKey, undefined);
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json() as { settings: { webSearch?: boolean; webSearchKeySet?: boolean }; log: unknown[] };
  assert.equal(state.settings.webSearch, true);
  assert.equal(state.settings.webSearchKeySet, true);
  assert.equal(JSON.stringify(state).includes(KEY), false);
  const onDisk = readFileSync(join(dir, "state.json"), "utf8");
  assert.equal(onDisk.includes(KEY), false);
  assert.equal(onDisk.includes(QUERY), false);
  assert.deepEqual(await tools(), ["list_agents", "run_agent", "list_models", "web_search", "web_extract"]);

  const answer = await call(QUERY);
  assert.equal(answer.result.isError, undefined);
  assert.match(answer.result.content[0]!.text, /Example/);
  assert.equal(answer.result.content[0]!.text.includes(QUERY), false);
  assert.equal(answer.result.content[0]!.text.includes(KEY), false);
  assert.equal(requests[0]?.authorization, `Bearer ${KEY}`);
  assert.equal((requests[0]?.body as { query?: string }).query, QUERY);
  const logged = await (await fetch(`http://127.0.0.1:${port}/api/state`)).text();
  assert.equal(logged.includes(QUERY), false);
  assert.equal(logged.includes(KEY), false);

  const extracted = (await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "web_extract", arguments: { url: "https://example.com/page" } } })).json()) as { result: { content: Array<{ text: string }> } };
  assert.equal(extracted.result.content[0]!.text.includes("Page text"), true);
  assert.equal(requests[1]?.path, "/extract");
  assert.deepEqual(requests[1]?.body, { urls: ["https://example.com/page"], extract_depth: "basic", format: "markdown" });
  const privatePage = (await (await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "web_extract", arguments: { url: "http://127.0.0.1/secret" } } })).json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  assert.equal(privatePage.result.isError, true);
  assert.equal(privatePage.result.content[0]!.text, "extract url must be a public http or https page");
  assert.equal(requests.length, 2);
  const afterExtract = await (await fetch(`http://127.0.0.1:${port}/api/state`)).text();
  assert.equal(afterExtract.includes("https://example.com/page"), false);
  assert.equal(afterExtract.includes("Page text"), false);
  assert.equal(afterExtract.includes(KEY), false);

  status = 429;
  const failed = await call(QUERY);
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.content[0]!.text, "search failed (429)");
  assert.equal(failed.result.content[0]!.text.includes(QUERY), false);

  assert.equal((await put({ clearWebSearchKey: true })).status, 200);
  const cleared = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json() as { settings: { webSearchKeySet?: boolean } };
  assert.equal(cleared.settings.webSearchKeySet, false);
  assert.equal((await tools()).includes("web_search"), false);
  assert.equal((await tools()).includes("web_extract"), false);
  const off = await call(QUERY);
  assert.equal(off.result.content[0]!.text, "Web search has no key.");
  } finally {
    if (previous === undefined) delete process.env.EASYSWITCH_WEB_SEARCH_URL;
    else process.env.EASYSWITCH_WEB_SEARCH_URL = previous;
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
