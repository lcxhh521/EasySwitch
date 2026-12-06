import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("total usage CSV exports one recorded total without source or request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.totalUsageCsv({ totals: { calls: 7, inputTokens: 11, outputTokens: 6, cachedTokens: 2, errors: 1, unmetered: 1, subscription: 0, unpriced: 1, durationMs: 300, translated: 4, passthrough: 3, retries: 1, dropped: 1 } }) as string;
  assert.match(csv, /当前范围","7","11","6","2","1","1","0","1","300","4","3","1","1"/);
  assert.doesNotMatch(csv, /provider|prompt|key/i);
});
