import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("public overview lists recorded calls without treating missing balance data as zero usage", () => {
  const context = vm.createContext({ state: { providers: [{ id: "relay", name: "普通中转" }, { id: "plan", name: "订阅来源", plan: { kind: "codex" } }] }, usage: { totals: { calls: 8 }, byProvider: { relay: { calls: 5 }, plan: { calls: 2 }, idle: { calls: 0 } } }, esc: (value: unknown) => String(value) });
  vm.runInContext(readFileSync(new URL("../../web/overview.js", import.meta.url), "utf8"), context);
  const html = vm.runInContext("renderOverview()", context) as string;
  assert.match(html, /普通中转[\s\S]*本月 5 次/);
  assert.doesNotMatch(html, /普通中转[\s\S]*暂无余额/);
  assert.match(html, /订阅来源[\s\S]*本月 2 次 · 订阅额度/);
  assert.doesNotMatch(html, /本月 0 次/);
  assert.match(html, /一共记下 8 次。其中 7 次能对上来源，还有 1 次对不上来源。/);
  assert.match(html, /不是厂商账单/);
});

test("an overview with no source points at the client page", () => {
  const context = vm.createContext({ state: { providers: [] }, usage: null, esc: (value: unknown) => String(value) });
  vm.runInContext(readFileSync(new URL("../../web/overview.js", import.meta.url), "utf8"), context);
  const html = vm.runInContext("renderOverview()", context) as string;
  assert.match(html, /还没有来源。到「客户端」页，把说明粘进去，然后点「启动」。/);
  assert.match(html, /用量还没读到/);
});

test("an overview with a source and no calls points at Start", () => {
  const context = vm.createContext({ state: { providers: [{ id: "relay", name: "中转" }] }, usage: { totals: { calls: 0 }, byProvider: {} }, esc: (value: unknown) => String(value) });
  vm.runInContext(readFileSync(new URL("../../web/overview.js", import.meta.url), "utf8"), context);
  const html = vm.runInContext("renderOverview()", context) as string;
  assert.match(html, /来源已经有了。到「客户端」页点「启动」。/);
  assert.doesNotMatch(html, /还没有来源/);
});
