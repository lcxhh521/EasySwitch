import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("historical session usage lists recorded calls and cost without request content", () => {
  const document = { body: { innerHTML: "" }, querySelector() { return null; }, addEventListener() {} };
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const summary = {
    totals: { calls: 3, inputTokens: 1, outputTokens: 1, cachedTokens: 0, errors: 0, unmetered: 0, costUsd: 1.5 },
    byProvider: {},
    byHarness: {},
    days: [],
    modelDays: [],
    sessionModels: {
      "10": [{ model: "relay/demo", calls: 2, inputTokens: 150, outputTokens: 20, cachedTokens: 50, errors: 0, unmetered: 0, costUsd: 0.5 }, { model: "relay/idle", calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, errors: 0, unmetered: 0, costUsd: 0 }],
      "11": [{ model: "relay/other", calls: 1, inputTokens: 0, outputTokens: 0, cachedTokens: 0, errors: 1, unmetered: 1, costUsd: 1 }],
    },
  };
  const csv = context.historicalSessionCsv(summary) as string;
  assert.match(csv, /11","relay\/other","1","0","0","0","1","1","1"/);
  assert.match(csv, /10","relay\/demo","2","150","20","50","0","0","0.5"/);
  assert.doesNotMatch(csv, /idle|prompt|key/i);
  context.__usageTest.state = { providers: [], display: { currency: "USD" } };
  context.__usageTest.usage = summary;
  const html = context.renderUsage();
  assert.match(html, /relay\/demo/);
  assert.match(html, /\$1.00/);
  assert.doesNotMatch(html, /<th class="num">未计量<\/th>/);
  assert.doesNotMatch(html, /relay\/idle/);
});
