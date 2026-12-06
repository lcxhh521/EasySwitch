import assert from "node:assert/strict";
import test from "node:test";
import { applyParamRules } from "../src/param-rules.ts";

test("a parameter rule can set or delete a field and cannot rewrite auth", () => {
  const body = { model: "coder", temperature: 1, metadata: { user: "old" }, authorization: "secret" };
  const next = applyParamRules(body, [
    { path: "temperature", op: "delete" },
    { path: "metadata.user", op: "set", value: "marked" },
    { path: "authorization", op: "set", value: "nope" },
  ]);
  assert.equal("temperature" in next, false);
  assert.equal(next.metadata.user, "marked");
  assert.equal(next.authorization, "secret");
  assert.equal(body.temperature, 1);
});
