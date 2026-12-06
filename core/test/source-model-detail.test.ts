import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("source usage rows show model and day detail without requiring a balance endpoint", () => {
  const document = { body: { innerHTML: "" }, querySelector() { return null; }, addEventListener() {} };
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "普通中转", icon: "openai" }], display: { currency: "USD" } };
  context.__usageTest.usage = { totals: { calls: 2, inputTokens: 7, outputTokens: 3, cachedTokens: 0, errors: 0, unmetered: 1, subscription: 1, unpriced: 0, costUsd: 0 }, byProvider: { relay: { calls: 2, inputTokens: 7, outputTokens: 3, cachedTokens: 0, errors: 0, unmetered: 1, subscription: 1, unpriced: 0, costUsd: 0, durationMs: 300, translated: 1 } }, byHarness: { codex: { calls: 2, inputTokens: 7, outputTokens: 3, errors: 0, unmetered: 1, subscription: 1, unpriced: 0, costUsd: 0 } }, days: [], modelDays: [{ day: "2026-11-30", provider: "relay", model: "demo", calls: 2, inputTokens: 7, outputTokens: 3, cachedTokens: 4, unmetered: 1, subscription: 1, unpriced: 0, durationMs: 300, translated: 2 }] };
  const html = context.renderUsage();
  assert.match(html, /普通中转/);
  assert.match(html, /2026-11-30 · demo · 2 次/);
  assert.match(html, /缓存 4/);
  assert.match(html, /平均 150ms/);
  assert.match(html, /翻译 2 次/);
  assert.match(html, /平均耗时/);
  assert.match(html, /未计量 1 次/);
  assert.match(html, />成功</);
  assert.match(html, /<td class="num">2<\/td><td class="num">2<\/td>/);
  assert.match(html, /套餐内 1 次 · 没有价格 0 次/);
});
