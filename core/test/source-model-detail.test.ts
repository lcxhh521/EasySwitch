import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("source usage rows show model and day detail without requiring a balance endpoint", () => {
  const document = { body: { innerHTML: "" }, querySelector() { return null; }, addEventListener() {} };
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "普通中转", icon: "openai" }], display: { currency: "USD" } };
  context.__usageTest.usage = { totals: { calls: 2, inputTokens: 7, outputTokens: 3, cachedTokens: 0, errors: 0, unmetered: 1, subscription: 1, unpriced: 0, costUsd: 0 }, byProvider: { relay: { calls: 2, inputTokens: 7, outputTokens: 3, cachedTokens: 0, errors: 0, unmetered: 1, subscription: 1, unpriced: 0, costUsd: 0, durationMs: 300, translated: 1 } }, byHarness: { codex: { calls: 2, inputTokens: 7, outputTokens: 3, errors: 0, unmetered: 1, subscription: 1, unpriced: 0, costUsd: 0 } }, days: [], modelDays: [{ day: "2026-11-30", provider: "relay", model: "demo", calls: 2, inputTokens: 7, outputTokens: 3, cachedTokens: 4, errors: 0, unmetered: 1, subscription: 1, unpriced: 0, durationMs: 300, translated: 2, passthrough: 0, retries: 0, dropped: 0 }] };
  const html = context.renderUsage();
  assert.match(html, /普通中转/);
  assert.match(html, /2026-11-30 · demo · 2 次 · 输入 7 · 输出 3 · 缓存 4/);
  assert.match(html, /成功 2，1 次没记下 token/);
  assert.doesNotMatch(html, /原样转发未计量|全部已计量|翻译 0%/);
  assert.match(html, /<details class="extra" data-keep="usage-export">/);
  assert.match(html, /导出模型明细 CSV/);
  assert.doesNotMatch(html, /data-keep="usage-export" open/);
  assert.doesNotMatch(html, /平均 150ms|翻译 2 次|未计量 1 次|套餐内 1 次 · 没有价格 0 次/);
  assert.match(html, /日期<\/th><th class="num">调用<\/th><th class="num">失败<\/th>/);
  assert.match(html, />成功</);
  assert.match(html, /<td class="num">2<\/td><td class="num">2<\/td>/);
  const csv = context.modelDayUsageCsv(context.__usageTest.usage, context.__usageTest.state.providers) as string;
  assert.match(csv, /未计量次数","套餐内次数","没有价格次数/);
  assert.match(csv, /"2026-11-30","普通中转","demo","2","7","3","4","0","1","1","0","300","2"/);
});
