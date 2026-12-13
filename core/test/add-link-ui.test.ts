import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("an add link fills the form and drops the key from the address", () => {
  const location = { pathname: "/", search: "?add=1&name=Demo&base=https://relay.example/v1&url=javascript:alert(1)&anthropic=https://api.anthropic.com&key=sk-test", hash: "" };
  let replaced = "";
  const history = { replaceState(_state: null, _title: string, url: string) { replaced = url; location.search = ""; location.hash = "#providers"; } };
  const context = vm.createContext({
    URLSearchParams,
    fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); },
    setInterval() {},
    location,
    history,
    window: { addEventListener() {} },
    document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} },
  });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const seen = vm.runInContext("({ page, name: addForm?.preset?.name, base: addForm?.preset?.baseUrl, anthropic: addForm?.preset?.anthropicBaseUrl, key: addForm?.draftKey })", context) as { page: string; name: string; base: string; anthropic: string; key: string };
  assert.equal(seen.page, "providers");
  assert.equal(seen.name, "Demo");
  assert.equal(seen.base, "https://relay.example/v1");
  assert.equal(seen.anthropic, "https://api.anthropic.com");
  assert.equal(seen.key, "sk-test");
  assert.equal(replaced, "/#providers");
  assert.doesNotMatch(replaced, /sk-test|key=/);
  context.__usageTest.state = { providers: [], bindings: {}, settings: {}, display: { currency: "USD" }, pools: [] };
  const html = context.renderProviders();
  assert.match(html, /value="Demo"/);
  assert.match(html, /value="https:\/\/relay\.example\/v1"/);
  assert.match(html, /value="sk-test"/);
  assert.match(html, /点「添加并测试」后才会保存/);
  assert.match(html, /data-keep="add-more" open/);
  assert.doesNotMatch(html, /javascript:alert/);
});

test("a normal visit does not open the add form", () => {
  const context = vm.createContext({
    URLSearchParams,
    fetch() { return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); },
    setInterval() {},
    location: { pathname: "/", search: "", hash: "" },
    history: { replaceState() { throw new Error("should not clean the address"); } },
    window: { addEventListener() {} },
    document: { querySelector() { return { textContent: "", className: "", innerHTML: "", remove() {} }; }, querySelectorAll() { return []; }, addEventListener() {} },
  });
  vm.runInContext(readFileSync(new URL("../../web/app.js", import.meta.url), "utf8"), context);
  const seen = vm.runInContext("({ page, open: addForm != null })", context) as { page: string; open: boolean };
  assert.equal(seen.page, "agents");
  assert.equal(seen.open, false);
});
