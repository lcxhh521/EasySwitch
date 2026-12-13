import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("chart tip shows recorded failures and coverage without request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { display: { currency: "USD" } };
  const html = context.chartTip({ day: "2026-11-30", calls: 4, inputTokens: 10, outputTokens: 2, cachedTokens: 3, errors: 1, unmetered: 1, subscription: 1, unpriced: 1, costUsd: 0.5 }) as string;
  assert.match(html, /2026-11-30/);
  assert.match(html, /12 token，4 次，缓存 3，失败 1，1 次没记下 token，1 次在套餐里，1 次没有价格/);
  assert.doesNotMatch(html, /未计量|套餐内|次调用/);
  assert.match(html, /估算 \$0.500/);
  assert.doesNotMatch(html, /prompt|key/i);
});
