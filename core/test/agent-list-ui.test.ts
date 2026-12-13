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

