import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("daily usage CSV keeps dates and counts without cost or request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.dailyUsageCsv({ days: [{ day: "2026-11-30", calls: 2, inputTokens: 8, outputTokens: 3 }] }) as string;
  assert.match(csv, /2026-11-30","2","8","3"/);
  assert.doesNotMatch(csv, /cost|prompt|key/i);
});
