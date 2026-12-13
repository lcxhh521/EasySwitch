import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("session rows show a short context summary and keep detail in CSV", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { port: 1, providers: [], bindings: {}, log: [], display: { currency: "USD" }, sessionDetails: [{ pid: 10, harness: "codex", model: "demo", startedAt: "2026-11-30T01:00:00.000Z", recordedCostUsd: 0.5, recordedModels: [{ model: "relay/demo", calls: 2, errors: 1, unmetered: 1, retries: 1, subscription: 1, unpriced: 1, dropped: 1, translated: 1, passthrough: 1, providers: 1, statuses: 2, costUsd: 0.5, durationMs: 300, inputTokens: 100, outputTokens: 20, cachedTokens: 25, lastAt: "2026-11-30T01:02:00.000Z" }] }] };
  const html = context.renderSessions();
  assert.match(html, /一共 2 次，成功 1，失败 1，估算 \$0\.500。上下文 100，输出 20，缓存 25。/);
  assert.match(html, /现在开着的/);
  assert.match(html, /1 个开着/);
  assert.match(html, /只在这台电脑上/);
  assert.doesNotMatch(html, /127\.0\.0\.1/);
  assert.match(html, /还没有请求。先接上一个来源。/);
  assert.match(html, /<h2>最近的请求<\/h2>/);
  assert.doesNotMatch(html, /增强会话|你的 agent/);
  assert.match(html, /relay\/demo · 2 次 · 成功 1 · 失败 1 · 上下文 100 · 输出 20 · 缓存 25 · 估算 \$0\.500/);
  assert.doesNotMatch(html, /成功占比|失败占比|未计量占比|最早启动|平均耗时/);
  const csv = context.sessionContextCsv(context.__usageTest.state.sessionDetails) as string;
  assert.match(csv, /成功占比","失败次数","失败占比/);
  assert.match(csv, /"relay\/demo","2","1","50","1","50","1","50","100","50","20","10","25","13","20","25","0.5","300","150","1","50"/);
});
