import assert from "node:assert/strict";
import test from "node:test";
import { modelForLaunch } from "../src/server.ts";

test("one model can launch without a saved choice", () => {
  const picked = modelForLaunch({ models: [{ providerId: "relay", model: "coder" }], keepLogin: false });
  assert.deepEqual(picked, { model: "relay/coder" });
});

test("several models ask for a choice instead of taking the first", () => {
  const picked = modelForLaunch({
    models: [{ providerId: "relay", model: "coder" }, { providerId: "relay", model: "mini" }],
    keepLogin: false,
  });
  assert.deepEqual(picked, { error: "有多个模型。先到客户端页选一个，再启动。" });
});

test("a saved choice wins, and Claude's own login can start with none", () => {
  const saved = modelForLaunch({
    binding: { providerId: "relay", model: "mini" },
    models: [{ providerId: "relay", model: "coder" }, { providerId: "relay", model: "mini" }],
    keepLogin: false,
  });
  assert.deepEqual(saved, { model: "relay/mini" });
  const claude = modelForLaunch({
    models: [{ providerId: "relay", model: "coder" }, { providerId: "relay", model: "mini" }],
    keepLogin: true,
  });
  assert.deepEqual(claude, { model: "" });
  const empty = modelForLaunch({ models: [], keepLogin: false });
  assert.deepEqual(empty, { error: "还没有可用的模型：先在「模型来源」里添加一个" });
});
