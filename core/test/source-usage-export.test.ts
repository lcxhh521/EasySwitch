import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("source usage CSV keeps recorded calls and excludes identifiers and zero rows", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const fields = { cachedTokens: 6, errors: 1, unmetered: 1, subscription: 1, unpriced: 0, durationMs: 300, translated: 4, passthrough: 1, retries: 1, dropped: 0 };
  const csv = context.sourceUsageCsv({ byProvider: { relay: { calls: 5, inputTokens: 10, outputTokens: 2, ...fields }, idle: { calls: 0, inputTokens: 0, outputTokens: 0, ...fields }, old: { calls: 1, inputTokens: 3, outputTokens: 4, ...fields } } }, [{ id: "relay", name: "普通中转" }]) as string;
  assert.match(csv, /普通中转","5","10","2","6","1","1","1","0","300","4","1","1","0"/);
  assert.match(csv, /历史来源","1","3","4","6","1","1","1","0","300","4","1","1","0"/);
  assert.doesNotMatch(csv, /relay|old|idle/);
});
