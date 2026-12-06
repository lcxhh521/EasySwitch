import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("session rows show recorded context and cache share", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { port: 1, providers: [], bindings: {}, log: [], display: { currency: "USD" }, sessionDetails: [{ pid: 10, harness: "codex", model: "demo", startedAt: "2026-11-30T01:00:00.000Z", recordedCostUsd: 0.5, recordedModels: [{ model: "relay/demo", calls: 2, errors: 1, unmetered: 1, retries: 1, subscription: 1, unpriced: 1, costUsd: 0.5, durationMs: 300, inputTokens: 100, outputTokens: 20, cachedTokens: 25, lastAt: "2026-11-30T01:02:00.000Z" }] }] };
  const html = context.renderSessions();
  assert.match(html, /已记录上下文 100/);
  assert.match(html, /平均已记录上下文 50/);
  assert.match(html, /平均输出 10/);
  assert.match(html, /平均缓存 13/);
  assert.match(html, /未计量 1 次/);
  assert.match(html, /缓存占比 25%/);
  assert.match(html, /已记录上下文 100 · 平均已记录上下文 50 · 输出 20 · 平均输出 10 · 输出占比 20% · 缓存 25 · 平均缓存 13 · 缓存占比 25%/);
  assert.match(html, /最近请求/);
  assert.match(html, /失败 1 次/);
  assert.match(html, /成功 1 次/);
  assert.match(html, /成功占比 50%/);
  assert.match(html, /失败占比 50%/);
  assert.match(html, /调用 2 次 · 成功 1 次 · 成功占比 50% · 失败 1 次 · 失败占比 50% · 未计量 1 次 · 未计量占比 50% · 已记录上下文 100 · 平均已记录上下文 50/);
  assert.match(html, /缓存占比 25% · 已记录估算 \$0.500/);
  assert.match(html, /最早启动/);
  assert.match(html, /平均耗时 150ms/);
  assert.match(html, /重试 1 次 · 重试占比 50%/);
  assert.match(html, /套餐内 1 次 · 套餐内占比 50% · 没有价格 1 次 · 没有价格占比 50%/);
});
