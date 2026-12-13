import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function page(poolForm: Record<string, unknown>) {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["a", "b"], icon: "letter:中", usedBy: [] }], pools: [], bindings: {}, display: { currency: "USD" }, settings: {} };
  context.poolForm = undefined;
  vm.runInContext("poolForm = " + JSON.stringify(poolForm), context);
  return context.renderProviders();
}

test("a new pool asks for a name, a short choice, and members", () => {
  const html = page({ name: "sonnet", strategy: "order", members: [] });
  assert.match(html, /<option value="order" selected>按顺序<\/option>/);
  assert.match(html, /<p class="hint">先用勾在前面的，它挂了再用后面的<\/p>/);
  assert.doesNotMatch(html, /按顺序：先用勾在前面的/);
  assert.match(html, /<details data-keep="pool-more">/);
  assert.doesNotMatch(html, /data-keep="pool-more" open/);
});

test("editing a pool that already uses a pattern shows the extra fields", () => {
  const html = page({ name: "sonnet", strategy: "fastest", members: [], pattern: "claude-*" });
  assert.match(html, /data-keep="pool-more" open/);
  assert.match(html, /最近成功更快的先用/);
});
