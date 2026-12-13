import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function page() {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  context.__usageTest.state = { providers: [{ id: "relay", name: "家里的中转", models: ["coder"], icon: "letter:中" }], display: { currency: "USD" } };
  return context;
}

test("a direct request is explained without protocol jargon", () => {
  const context = page();
  const row = context.explain({ harness: "claude", model: "relay/coder", providerId: "relay", route: "anthropic-native", status: 200, ms: 12, inputTokens: 1000, outputTokens: 20, cachedTokens: 5, contextPercent: 3 });
  assert.match(row.title, /Claude Code → 家里的中转/);
  assert.match(row.title, /coder/);
  assert.match(row.why, /请求没有改写，直接发给这个来源。上下文 1,000，输出 20，缓存 5，大约用了上下文的 3%。耗时 12ms。/);
  assert.doesNotMatch(row.why, /原生支持|协议/);
});

test("a translated request says what was left behind", () => {
  const context = page();
  const row = context.explain({ harness: "codex", model: "relay/coder", providerId: "relay", route: "chat-translate", status: 200, ms: 8, dropped: ["tool:web_search"] });
  assert.match(row.why, /ChatGPT 用的协议这个来源不收，所以先翻译成 Chat 再发出。没带上网页搜索。耗时 8ms。/);
});

test("a pool failure says the next source was tried", () => {
  const context = page();
  const row = context.explain({ harness: "codex", model: "pool/coder", providerId: "relay", route: "responses-native", status: 429, ms: 4, pool: "coder", attempt: 1, attempts: 2, poolReason: "按顺序，先试排在前面的。" });
  assert.match(row.title, /失败 429/);
  assert.match(row.why, /模型池「coder」的第 1 个来源没答上，已经换下一个。请求没有改写，直接发给这个来源。耗时 4ms。/);
  assert.doesNotMatch(row.why, /按顺序/);
});

test("the last pool failure says every source was tried", () => {
  const context = page();
  const row = context.explain({ harness: "codex", model: "pool/coder", providerId: "relay", route: "responses-native", status: 502, ms: 6, pool: "coder", attempt: 2, attempts: 2 });
  assert.match(row.why, /模型池「coder」的来源都试过了，最后一个也没答上。请求没有改写，直接发给这个来源。耗时 6ms。/);
  assert.doesNotMatch(row.why, /已经换下一个|用的是第 2 个来源/);
});

test("a pool success keeps the reason it was chosen", () => {
  const context = page();
  const row = context.explain({ harness: "codex", model: "pool/coder", providerId: "relay", route: "responses-native", status: 200, ms: 9, pool: "coder", attempt: 2, attempts: 3, poolReason: "按速度，最近成功更快的先试" });
  assert.match(row.why, /模型池「coder」用的是第 2 个来源，按速度，最近成功更快的先试。请求没有改写，直接发给这个来源。耗时 9ms。/);
});
