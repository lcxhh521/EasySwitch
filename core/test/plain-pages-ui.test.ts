import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("the main navigation calls the page 客户端", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const agents = html.indexOf('data-page="agents"');
  const overview = html.indexOf('data-page="overview"');
  assert.ok(agents >= 0 && agents < overview);
  assert.match(html, /data-page="agents">客户端</);
  assert.doesNotMatch(html, /data-page="agents">Agent</);
});

test("the menu bar starts a client without calling it an enhanced session", () => {
  const swift = readFileSync(new URL("../../menubar/main.swift", import.meta.url), "utf8");
  assert.match(swift, /用 EasySwitch 启动 ChatGPT/);
  assert.match(swift, /用 EasySwitch 启动 Claude Code/);
  assert.match(swift, /现在开着：/);
  assert.doesNotMatch(swift, /增强会话/);
  assert.match(swift, /全部回到原来的方式/);
  assert.doesNotMatch(swift, /全部退回原生/);
  assert.match(swift, /readableError/);
  assert.match(swift, /没能启动", self\?\.readableError\(body\)/);
});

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
  assert.match(html, /到「客户端」页看装了哪个/);
  assert.doesNotMatch(html, /接活的 agent/);
});

test("a task names the model it will use before it is sent", () => {
  const context = page();
  context.__usageTest.state.providers = [{ id: "relay", name: "中转", models: ["coder", "mini"], icon: "letter:中" }];
  vm.runInContext('agentList = [{ id: "codex", name: "ChatGPT", installed: true, can: { headless: true, efforts: [], tiers: [] } }]', context);
  const first = context.renderTasks();
  assert.match(first, /id="task-model">这次用 coder/);
  assert.doesNotMatch(first, /自动选一个/);
  context.__usageTest.state.bindings = { codex: { providerId: "relay", model: "mini" } };
  assert.match(context.renderTasks(), /id="task-model">这次用 mini/);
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

test("the agent page explains setup once", () => {
  const context = page();
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中" }], bindings: {}, profiles: [], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  const empty = context.renderAgents();
  assert.match(empty, /设好模型之后，可以存成一个方案，以后一键切回/);
  assert.match(empty, /不改它们自己的配置/);
  assert.doesNotMatch(empty, /平时都走原生|档位、小模型/);
  context.__usageTest.state.profiles = [{ id: "f-1", name: "省钱", agents: 1, line: "ChatGPT 用 coder" }];
  assert.match(context.renderAgents(), /把现在每个程序用的模型存下来，之后一键切回/);
});

test("adding a source tells the user to press start", () => {
  const context = page();
  assert.equal(context.sourceAddedNote("中转", "coder", 1), "已添加「中转」。点这一页的「启动」。");
  assert.equal(context.sourceAddedNote("中转", null, 2), "已添加「中转」，读到 2 个模型。选一个，再点「启动」。");
  assert.equal(context.sourceAddedNote("中转", null, 0), "已添加「中转」。到来源页确认地址和 Key。");
});

test("the model list does not explain how the request is sent", () => {
  const source = readFileSync(new URL("../../web/app.js", import.meta.url), "utf8");
  const start = source.indexOf("function openPicker");
  const end = source.indexOf("const choose = async", start);
  const body = source.slice(start, end);
  assert.match(body, /只显示常用。搜索，或点左边的图标，能看到全部。/);
  assert.match(body, /留在常用/);
  assert.doesNotMatch(body, /ROUTE[o.route]|加到这个 agent/);
});
