import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function page() {
  const context = vm.createContext({ URLSearchParams, fetch() { return Promise.resolve(); }, setInterval() {}, location: { search: "", hash: "" }, window: { addEventListener() {} }, document: { querySelector() { return null; }, addEventListener() {} } });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  return context;
}

test("adding a relay starts with name, address, and key", () => {
  const context = page();
  vm.runInContext("addForm = { preset: null }; presets = []; presetQuery = \"\";", context);
  const html = context.renderAddForm();
  const addressAt = html.indexOf("<label>地址</label>");
  const keyAt = html.indexOf("<label>Key</label>");
  const extraAt = html.indexOf("data-keep=\"add-more\"");
  assert.ok(addressAt >= 0 && addressAt < keyAt && keyAt < extraAt);
  assert.match(html, /Key 只存在这台 Mac 的钥匙串里/);
  assert.doesNotMatch(html, /OpenAI 兼容地址|API Key/);
  assert.match(html, /<details data-keep="add-more">/);
  assert.doesNotMatch(html, /data-keep="add-more" open/);
  assert.match(html, /普通中转站不用填/);
});

test("a preset with its own Anthropic address shows that field open", () => {
  const context = page();
  vm.runInContext("addForm = { preset: { id: \"anthropic\", name: \"Anthropic\", baseUrl: \"https://api.anthropic.com\", anthropicBaseUrl: \"https://api.anthropic.com\" } }; presets = []; presetQuery = \"\";", context);
  const html = context.renderAddForm();
  assert.match(html, /<details data-keep="add-more" open>/);
  assert.match(html, /value="https:\/\/api.anthropic.com"/);
});

test("preset buttons stay hidden until a name is typed", () => {
  const context = page();
  vm.runInContext('presets = [{ id: "relay", name: "自定义中转站", category: "自定义", icon: "letter:中", baseUrl: "" }, { id: "kimi", name: "Kimi", category: "国内官方", icon: "letter:K", baseUrl: "https://api.moonshot.cn/v1" }, { id: "deepseek", name: "DeepSeek", category: "国内官方", icon: "letter:D", baseUrl: "https://api.deepseek.com/v1" }]; presetQuery = ""; addForm = { preset: null };', context);
  const quiet = context.presetGroups();
  assert.match(quiet, /自定义中转站/);
  assert.doesNotMatch(quiet, /data-preset="kimi"|data-preset="deepseek"/);
  assert.match(quiet, /例如 DeepSeek、Kimi/);
  vm.runInContext('presetQuery = "kimi";', context);
  const found = context.presetGroups();
  assert.match(found, /data-preset="kimi"/);
  assert.doesNotMatch(found, /data-preset="deepseek"/);
});
