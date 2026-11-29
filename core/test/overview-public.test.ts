import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("public overview lists recorded calls without treating missing balance data as zero usage", () => {
  const context = vm.createContext({ state: { providers: [{ id: "relay", name: "普通中转" }, { id: "plan", name: "订阅来源", plan: { kind: "codex" } }] }, usage: { totals: { calls: 8 }, byProvider: { relay: { calls: 5 }, plan: { calls: 2 }, idle: { calls: 0 } } }, esc: (value: unknown) => String(value) });
  vm.runInContext(readFileSync(new URL("../../web/overview.js", import.meta.url), "utf8"), context);
  const html = vm.runInContext("renderOverview()", context) as string;
  assert.match(html, /普通中转[\s\S]*本月已记录 5 次调用 · 暂无余额或额度接口/);
  assert.match(html, /订阅来源[\s\S]*本月已记录 2 次调用/);
  assert.doesNotMatch(html, /本月已记录 0 次调用/);
  assert.match(html, /7 次可归到来源，另有 1 次未归到来源/);
});
