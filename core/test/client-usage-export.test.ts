import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("client usage CSV uses display names and omits zero rows and identifiers", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const fields = { cachedTokens: 7, errors: 1, unmetered: 1, subscription: 0, unpriced: 1, durationMs: 200, translated: 3, passthrough: 1, retries: 0, dropped: 1 };
  const csv = context.clientUsageCsv({ byHarness: { codex: { calls: 4, inputTokens: 9, outputTokens: 1, ...fields }, idle: { calls: 0, inputTokens: 0, outputTokens: 0, ...fields }, old: { calls: 2, inputTokens: 3, outputTokens: 5, ...fields } } }, { codex: { name: "ChatGPT" } }) as string;
  assert.match(csv, /ChatGPT","4","9","1","7","1","1","0","1","200","3","1","0","1"/);
  assert.match(csv, /历史客户端","2","3","5","7","1","1","0","1","200","3","1","0","1"/);
  assert.doesNotMatch(csv, /codex|idle|old/);
});
