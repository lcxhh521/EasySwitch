import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("model-day CSV uses source names and keeps model names without source identifiers", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.modelDayUsageCsv({ modelDays: [{ day: "2026-11-30", provider: "relay", model: "demo", calls: 2, inputTokens: 7, outputTokens: 3, cachedTokens: 4, errors: 1, unmetered: 1, subscription: 0, unpriced: 1, durationMs: 80, translated: 2, passthrough: 0, retries: 1, dropped: 0 }] }, [{ id: "relay", name: "普通中转" }]) as string;
  assert.match(csv, /2026-11-30","普通中转","demo","2","7","3","4","1","1","0","1","80","2","0","1","0"/);
  assert.doesNotMatch(csv, /relay/);
});
