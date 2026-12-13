import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("an account proxy stays closed unless one is already set", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = {
    providers: [],
    bindings: {},
    accountSettings: { autoPick: false },
    accounts: [
      { id: "a1", harness: "codex", label: "个人", enabled: true },
      { id: "a2", harness: "claude", label: "工作", enabled: true, proxy: "http://127.0.0.1:7890" },
    ],
  };
  const html = context.renderAccounts();
  assert.match(html, /<details data-keep="acc-proxy-a1">/);
  assert.doesNotMatch(html, /data-keep="acc-proxy-a1" open/);
  assert.match(html, /单独的代理，一般不用填/);
  assert.match(html, /data-keep="acc-proxy-a2" open/);
  assert.match(html, /这个账号用单独的代理/);
});
