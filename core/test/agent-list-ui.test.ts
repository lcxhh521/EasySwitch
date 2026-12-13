import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("agents that are not installed stay behind one closed list", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中" }], bindings: {}, profiles: [], prefs: {}, codexPath: "/usr/bin/codex", claudePath: "/usr/bin/claude" };
  vm.runInContext('agentList = [{ id: "codex", name: "ChatGPT", vendor: "OpenAI", icon: "openai", support: "ready", installed: true, note: "ok", can: { interactive: true, verified: true, efforts: [], tiers: [] } }, { id: "pi", name: "Pi", vendor: "pi", icon: "letter:P", support: "planned", installed: false, note: "还没装" }]', context);
  const html = context.renderAgents();
  const listAt = html.indexOf('<details class="extra" data-keep="agents-missing">');
  assert.ok(listAt > html.indexOf("已安装"));
  assert.match(html, /还没安装的/);
  assert.match(html, /1 个，点开再看/);
  assert.doesNotMatch(html, /data-keep="agents-missing" open/);
  assert.ok(html.indexOf("Pi") > listAt);
  assert.match(html, /不改它们自己的配置/);
});

test("an installed agent with a launcher says it can start", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中" }], bindings: {}, profiles: [], prefs: {}, codexPath: "/usr/bin/codex", claudePath: "/usr/bin/claude" };
  vm.runInContext('agentList = [{ id: "pi", name: "Pi", vendor: "pi", icon: "letter:P", support: "planned", installed: true, note: "私有目录", can: { interactive: true, verified: false, efforts: [], tiers: [] } }]', context);
  const html = context.renderAgents();
  const row = html.slice(html.indexOf("Pi"));
  assert.match(row, /可启动/);
  assert.doesNotMatch(row, /接入中/);
  assert.match(row, /还没在真实程序上实测/);
});

test("auxiliary models stay closed until one is chosen", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中", usedBy: [] }], bindings: {}, profiles: [], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  vm.runInContext('agentList = [{ id: "pi", name: "Pi", vendor: "pi", icon: "letter:P", support: "planned", installed: true, note: "私有目录", can: { interactive: true, verified: true, efforts: ["low"], tiers: [{ id: "small", label: "小任务", hint: "标题" }] } }]', context);
  const html = context.renderAgents();
  assert.match(html, /想得多深/);
  assert.match(html, /<details class="agent-more" data-keep="agent-more-pi">/);
  assert.doesNotMatch(html, /data-keep="agent-more-pi" open/);
  context.__usageTest.state.prefs = { pi: { tiers: { small: "relay/coder" } } };
  const chosen = context.renderAgents();
  assert.match(chosen, /data-keep="agent-more-pi" open/);
  assert.match(chosen, /其他模型 · 1 个已单独设置/);
  assert.match(chosen, /coder/);
});

test("the profile bar says which models a saved setup will restore", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [], bindings: {}, profiles: [{ id: "f-1", name: "专注", agents: 1, line: "ChatGPT 用 gpt" }], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  vm.runInContext('agentList = []', context);
  const html = context.renderAgents();
  assert.match(html, /data-line="ChatGPT 用 gpt"/);
  assert.match(html, /id="profile-line">ChatGPT 用 gpt/);
});

test("one model can start without a separate selection", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中", usedBy: [] }], bindings: {}, profiles: [], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  vm.runInContext('agentList = []', context);
  const one = context.renderAgents();
  assert.match(one, /用 coder 启动/);
  assert.match(one, /只有 coder，点右边就能启动/);
  assert.match(one, />原来的</);
  assert.doesNotMatch(one, /data-launch="codex"[^>]*disabled/);
  context.__usageTest.state.providers[0].models = ["coder", "mini"];
  const many = context.renderAgents();
  assert.doesNotMatch(many, /data-launch="codex"[^>]*disabled/);
  assert.match(many, /先选模型/);
  assert.match(many, /点这里选出模型/);
  assert.match(many, /点「先选模型」/);
  assert.doesNotMatch(many, /用 coder 启动|用 mini 启动/);
});

test("the empty agent page says to paste a source and then press start", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [], bindings: {}, profiles: [], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  vm.runInContext('agentList = []', context);
  const html = context.renderAgents();
  assert.match(html, /先接上一个来源/);
  assert.match(html, /回到这一页，点「启动」/);
  assert.match(html, /先接来源/);
  assert.match(html, /先去添加一个来源/);
  assert.doesNotMatch(html, /启动增强会话|三步接入/);
  const source = readFileSync(new URL("../../web/app.js", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("async function openAddSource"), source.indexOf("function modelCount"));
  assert.match(body, /\/api\/presets/);
  assert.match(source, /function stayForPaste/);
  assert.match(source, /#onboard textarea/);
  assert.match(source, /scrollIntoView/);
  assert.match(source, /if \(!stayForPaste\(\)\) openAddSource\(\)/);
});

test("a chosen model says it applies to this window", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中", usedBy: [] }], bindings: { codex: { providerId: "relay", model: "coder" } }, profiles: [], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  vm.runInContext("agentList = []", context);
  const html = context.renderAgents();
  assert.match(html, /这个窗口用右边的模型/);
  assert.match(html, /只在这次打开的窗口里用这里选的模型/);
  assert.doesNotMatch(html, /增强会话/);
});

test("a finished import stays visible after the paste box closes", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中", usedBy: [] }], bindings: { codex: { providerId: "relay", model: "coder" } }, profiles: [], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  vm.runInContext('agentList = []; importNote = "已添加「中转」。点这一页的「启动」。"', context);
  const html = context.renderAgents();
  assert.match(html, /id="import-note"/);
  assert.match(html, /点这一页的「启动」/);
  assert.doesNotMatch(html, /先接上一个来源/);
});

test("a failed paste keeps its error on the empty agent page", () => {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [], bindings: {}, profiles: [], prefs: {}, codexPath: "/bin/codex", claudePath: "/bin/claude" };
  vm.runInContext('agentList = []; importError = "没有认出地址或 Key"', context);
  const html = context.renderAgents();
  assert.match(html, /class="msg bad"/);
  assert.match(html, /没有认出地址或 Key/);
  assert.match(html, /先接上一个来源/);
});

