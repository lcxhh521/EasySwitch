import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("total usage CSV exports one recorded total without source or request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.totalUsageCsv({ totals: { calls: 7, inputTokens: 11, outputTokens: 6 } }) as string;
  assert.match(csv, /当前范围","7","11","6"/);
  assert.doesNotMatch(csv, /provider|prompt|key/i);
});
