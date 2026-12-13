import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("key usage CSV uses labels and omits key identifiers", () => {
  const document = { body: { innerHTML: "" }, querySelector() { return null; }, addEventListener() {} };
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const providers = [{ id: "relay", name: "普通中转", keys: [{ id: "k-secret", label: "主 Key" }] }];
  const summary = {
    totals: { calls: 2, inputTokens: 10, outputTokens: 4, cachedTokens: 0, errors: 1, costUsd: 0 },
    byProvider: {},
    byHarness: {},
    days: [],
    modelDays: [],
    byKey: {
      "relay#k-secret": { calls: 2, inputTokens: 10, outputTokens: 4, cachedTokens: 6, errors: 1, unmetered: 1, subscription: 0, unpriced: 1, durationMs: 300, translated: 1, passthrough: 1, retries: 1, dropped: 0 },
      "old#k-hidden": { calls: 1, inputTokens: 3, outputTokens: 1, cachedTokens: 2, errors: 0, unmetered: 0, subscription: 1, unpriced: 0, durationMs: 40, translated: 1, passthrough: 0, retries: 0, dropped: 1 },
      "relay#k-idle": { calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, errors: 0, unmetered: 0, subscription: 0, unpriced: 0, durationMs: 0, translated: 0, passthrough: 0, retries: 0, dropped: 0 },
    },
  };
  const csv = context.keyUsageCsv(summary, providers) as string;
  assert.match(csv, /普通中转","主 Key","2","10","4","6","1","1","0","1","300","1","1","1","0"/);
  assert.match(csv, /历史来源","历史 Key","1","3","1","2","0","0","1","0","40","1","0","0","1"/);
  assert.doesNotMatch(csv, /relay|k-secret|k-hidden|k-idle/);
  context.__usageTest.state = { providers, display: { currency: "USD" } };
  context.__usageTest.usage = summary;
  const html = context.renderUsage();
  assert.match(html, /主 Key/);
  assert.match(html, /日期<\/th><th class="num">调用<\/th><th class="num">失败<\/th>/);
  assert.match(html, /主 Key<\/td><td class="num">2<\/td><td class="num">10<\/td><td class="num">4<\/td><td class="num">6<\/td><td class="num">1<\/td>/);
  assert.doesNotMatch(html, /主 Key<\/td><td class="num">2<\/td><td class="num">10<\/td><td class="num">4<\/td><td class="num">6<\/td><td class="num">1<\/td><td class="num">1<\/td>/);
  assert.doesNotMatch(html, /k-secret|k-hidden/);
});
