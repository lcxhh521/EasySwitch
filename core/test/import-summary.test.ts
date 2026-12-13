import assert from "node:assert/strict";
import test from "node:test";
import { describeImport } from "../src/import-summary.ts";

test("one recognized model tells the user to start with it", () => {
  const text = describeImport({ name: "中转", models: ["coder"], hasKey: true, probe: "pass", attached: [] });
  assert.equal(text, "已添加「中转」，读到 1 个模型。测试通过。点「用 coder 启动」。");
});

test("an attached agent is named, and a missing key is not called a passed test", () => {
  const text = describeImport({ name: "中转", models: ["coder", "mini"], hasKey: false, probe: "none", attached: ["codex"], boundModel: "coder" });
  assert.match(text, /没有 Key，还没测试/);
  assert.match(text, /ChatGPT 会用 coder。点这一页的「启动」。/);
  assert.doesNotMatch(text, /绑定都没有动|测试通过/);
});
