import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("recorded call CSV uses client names and omits request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.recordedCallsCsv([
    { at: "2026-11-30T01:02:00.000Z", harness: "codex", sessionId: "10", model: "relay/demo", status: 200, ms: 150, inputTokens: 100, outputTokens: 20, cachedTokens: 25, costUsd: 0.5, route: "translate", pricing: "estimated", attempt: 2, attempts: 3, dropped: 1 },
  ], { codex: { name: "ChatGPT" } }) as string;
  assert.match(csv, /2026-11-30T01:02:00.000Z","ChatGPT","10","relay\/demo","200","150","100","20","25","0.5","翻译","已估算","2","3","1"/);
  assert.doesNotMatch(csv, /prompt|secret|codex/i);
});
