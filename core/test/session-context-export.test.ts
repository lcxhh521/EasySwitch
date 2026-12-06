import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("session context CSV includes recorded cache share without request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.sessionContextCsv([{ pid: 10, startedAt: "2026-11-30T01:00:00.000Z", recordedModels: [{ model: "relay/demo", calls: 2, errors: 1, unmetered: 1, retries: 1, subscription: 1, unpriced: 1, dropped: 1, translated: 1, passthrough: 1, providers: 1, statuses: 2, costUsd: 0.5, durationMs: 300, inputTokens: 100, outputTokens: 20, cachedTokens: 25, lastAt: "2026-11-30T01:02:00.000Z" }] }]) as string;
  assert.match(csv, /10","2026-11-30T01:00:00.000Z","relay\/demo","2","1","50","1","50","1","50","100","50","20","10","25","13","20","25","0.5","300","150","1","50","1","50","1","50","1","50","1","50","1","50","1","2","2026-11-30T01:02:00.000Z"/);
  assert.doesNotMatch(csv, /prompt|key/i);
});
