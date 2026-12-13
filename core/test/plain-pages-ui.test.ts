import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function page() {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [], bindings: {}, profiles: [], prefs: {}, accounts: [], accountSettings: { autoPick: false } };
  vm.runInContext("agentList = []; taskList = { tasks: [] }", context);
  return context;
}

test("the task page says what to click and that work stays read only", () => {
  const html = page().renderTasks();
  assert.match(html, /让它在后台做一件事/);
  assert.match(html, /点「派出去」/);
  assert.match(html, /它只能读文件和搜索，不会改文件/);
  assert.doesNotMatch(html, /默认的只读权限|互相派的/);
});

test("account explanations stay short until the storage detail is opened", () => {
  const html = page().renderAccounts();
  assert.match(html, /同一个程序的多个登录，不改平时的配置/);
  assert.match(html, /不会改 ~[/][.]codex 和 ~[/][.]claude/);
  assert.match(html, /<details class="extra"><summary[^>]*>登录存在哪<[/]summary>/);
  assert.doesNotMatch(html, /<details class="extra" open/);
  assert.match(html, /CODEX_HOME/);
  assert.doesNotMatch(html, /登录令牌不经过 EasySwitch/);
});

test("subscription sign-in uses the same words as the rest of the page", () => {
  const html = page().planCard();
  assert.match(html, /用 ChatGPT 订阅登录/);
  assert.match(html, /用 GitHub Copilot 订阅/);
  assert.match(html, /Claude 的订阅不在这里用/);
  assert.match(html, /这个登录方式要注意什么/);
  assert.doesNotMatch(html, /Continue with ChatGPT|Hermes/);
  assert.doesNotMatch(html, /<details class="extra" open/);
});
