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
      "relay#k-secret": { calls: 2, inputTokens: 10, outputTokens: 4, errors: 1 },
      "old#k-hidden": { calls: 1, inputTokens: 3, outputTokens: 1, errors: 0 },
      "relay#k-idle": { calls: 0, inputTokens: 0, outputTokens: 0, errors: 0 },
    },
  };
  const csv = context.keyUsageCsv(summary, providers) as string;
  assert.match(csv, /普通中转","主 Key","2","10","4","1"/);
  assert.match(csv, /历史来源","历史 Key","1","3","1","0"/);
  assert.doesNotMatch(csv, /relay|k-secret|k-hidden|k-idle/);
  context.__usageTest.state = { providers, display: { currency: "USD" } };
  context.__usageTest.usage = summary;
  const html = context.renderUsage();
  assert.match(html, /主 Key/);
  assert.doesNotMatch(html, /k-secret|k-hidden/);
});
