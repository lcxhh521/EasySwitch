import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("session call CSV lists recorded calls without request content", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const csv = context.sessionCallCsv(
    [{ pid: 10, harness: "codex", startedAt: "2026-11-30T01:00:00.000Z" }],
    [{
      sessionId: "10",
      at: "2026-11-30T01:02:00.000Z",
      model: "relay/demo",
      status: 200,
      ms: 150,
      route: "chat-translate",
      attempt: 2,
      attempts: 3,
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 25,
      costUsd: 0.5,
      dropped: ["tool:web_search"],
      note: "prompt secret",
      keyId: "key-secret",
    }, {
      sessionId: "11",
      at: "2026-11-30T01:03:00.000Z",
      model: "other/demo",
      status: 500,
      ms: 10,
      route: "responses-native",
    }],
  ) as string;
  assert.match(csv, /10","2026-11-30T01:00:00.000Z","2026-11-30T01:02:00.000Z","relay\/demo","200","150","100","20","25","0.5","翻译","是","否","已估算","1","ChatGPT","2","3"/);
  assert.doesNotMatch(csv, /other\/demo|prompt|secret|web_search|key-secret/i);
});
