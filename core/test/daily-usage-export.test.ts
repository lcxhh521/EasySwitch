import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("daily usage CSV keeps dates and counts without cost or request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.dailyUsageCsv({ days: [{ day: "2026-11-30", calls: 2, inputTokens: 8, outputTokens: 3, cachedTokens: 4, errors: 1, unmetered: 1, subscription: 1, unpriced: 0, durationMs: 300, translated: 1, passthrough: 1, retries: 1, dropped: 0 }] }) as string;
  assert.match(csv, /2026-11-30","2","8","3","4","1","1","1","0","300","150","1","1","1","0"/);
  assert.doesNotMatch(csv, /cost|prompt|key/i);
});
