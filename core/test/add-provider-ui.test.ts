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
  const keyAt = html.indexOf("API Key");
  const extraAt = html.indexOf("data-keep=\"add-more\"");
  assert.ok(html.indexOf("OpenAI 兼容地址") < keyAt && keyAt < extraAt);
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
