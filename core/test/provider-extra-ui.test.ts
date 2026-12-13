import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function page() {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  return context;
}

test("uncommon provider tools stay behind one closed section", () => {
  const context = page();
  context.__usageTest.state = { providers: [], bindings: {}, display: { currency: "USD" }, settings: {} };
  const html = context.renderProviders();
  const detailsAt = html.indexOf('<details class="extra" data-keep="provider-more">');
  const sourcesAt = html.indexOf("模型来源");
  assert.ok(sourcesAt >= 0 && detailsAt > sourcesAt);
  assert.match(html, /指令、技能、映射、脱敏这些不常用的都在这里/);
  assert.doesNotMatch(html, /<details class="extra" data-keep="provider-more" open>/);
  assert.ok(html.indexOf("模型映射") > detailsAt);
});

test("importing an existing config stays behind the add button", () => {
  const context = page();
  context.__usageTest.state = { providers: [], bindings: {}, display: { currency: "USD" }, settings: {} };
  const html = context.renderProviders();
  const addAt = html.indexOf("＋ 添加模型来源");
  const importAt = html.indexOf('data-keep="provider-import"');
  assert.ok(addAt >= 0 && importAt > addAt);
  assert.doesNotMatch(html, /data-keep="provider-import" open/);
  assert.match(html, /从 OpenCodex 配置导入/);
  assert.match(html, /从本机的 Claude、Codex、CC Switch 导入/);
  assert.doesNotMatch(html, /从 opencodex 导入/);
});

test("model pools stay closed until there is a reason to open them", () => {
  const context = page();
  context.__usageTest.state = { providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中", baseUrl: "https://relay.example/v1", route: "chat-translate", hasKey: true, usedBy: [] }], bindings: {}, display: { currency: "USD" }, settings: {}, pools: [] };
  const html = context.renderProviders();
  assert.match(html, /data-keep="provider-pools"/);
  assert.match(html, /一般不用打开/);
  assert.doesNotMatch(html, /data-keep="provider-pools" open/);
  context.__usageTest.state.pools = [{ id: "coder", name: "coder", strategy: "order", members: ["relay/coder"], live: ["relay/coder"] }];
  const used = context.renderProviders();
  assert.match(used, /1 个。一个挂了就换下一个/);
  assert.doesNotMatch(used, /data-keep="provider-pools" open/);
  context.__usageTest.state.pools = [];
  context.__usageTest.state.providers.push({ id: "other", name: "另一家", models: ["coder"], icon: "letter:另", baseUrl: "https://other.example/v1", route: "chat-translate", hasKey: true, usedBy: [] });
  assert.match(context.renderProviders(), /有同名模型，打开可以合成/);
});

test("the closed section names the extras that are already on", () => {
  const context = page();
  context.__usageTest.state = {
    providers: [],
    bindings: {},
    display: { currency: "USD" },
    settings: {
      modelMap: [{ from: "fast", to: "relay/small" }],
      think: "strip",
      paramRules: [{ op: "delete", path: "temperature" }],
      contextWindows: { "relay/coder": 1000 },
      mask: [{ find: "secret" }],
      otlpUrl: "http://127.0.0.1:9",
      webSearch: true,
      imageGen: true,
      keepAwake: true,
    },
    instructions: [{ id: "i", name: "写法", text: "短一点" }],
    skills: [{ id: "s", name: "查资料", description: "需要时", text: "先查" }],
    subagents: [{ id: "a", name: "校对", description: "收尾", text: "看一遍" }],
    hooks: [{ id: "h", name: "拦住", action: "block", match: "密钥" }],
    mcpServers: [{ id: "m", name: "文档", transport: "stdio", command: "docs" }],
    clients: [{ id: "c", name: "本机", tokens: 0 }],
  };
  const html = context.renderProviders();
  assert.match(html, /已打开：指令 1、技能 1、子代理 1、钩子 1、模型映射、思考标签、MCP 1、参数改写、上下文窗口、脱敏、客户端 1、用量导出、网页搜索、生图、保持唤醒/);
  assert.doesNotMatch(html, /<details class="extra" data-keep="provider-more" open>/);
});

test("a source says it translates instead of using protocol jargon", () => {
  const context = page();
  context.__usageTest.state = {
    providers: [{ id: "relay", name: "中转", models: ["coder"], icon: "letter:中", usedBy: [], baseUrl: "https://relay.example/v1", route: "chat-translate", hasKey: true }],
    bindings: {},
    display: { currency: "USD" },
    settings: {},
    pools: [],
  };
  vm.runInContext('openProvider = "relay";', context);
  const html = context.renderProviders();
  assert.match(html, /ChatGPT：先翻译再发/);
  assert.match(html, /Claude Code：先翻译再发/);
  const probeAt = html.indexOf("测试能不能用");
  const moreAt = html.indexOf('data-keep="provider-more-relay"');
  assert.ok(probeAt > 0 && moreAt > probeAt);
  assert.match(html, /<details data-keep="provider-more-relay">/);
  assert.match(html, /价格、代理和再加一把 Key/);
  assert.doesNotMatch(html, /data-keep="provider-more-relay" open/);
  context.__usageTest.state.providers[0].proxy = "http://127.0.0.1:7890";
  const withProxy = context.renderProviders();
  assert.match(withProxy, /data-keep="provider-more-relay" open/);
  assert.match(withProxy, /这个来源有单独的代理/);
});
