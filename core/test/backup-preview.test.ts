import assert from "node:assert/strict";
import test from "node:test";
import { previewBackup } from "../src/backup-preview.ts";

test("a backup preview names sources and hides secrets", () => {
  const current = { providers: [{ name: "Old" }], bindings: [{}], settings: { mask: [{ find: "sk-live-secret" }] }, clients: [{ name: "phone", tokenHash: "abc" }] };
  const next = { providers: [{ name: "New", baseUrl: "http://user:secret@example.com" }], bindings: [{}, {}], instructions: [{ text: "hidden prompt" }], clients: [] };
  const preview = previewBackup(current, next);
  assert.deepEqual(preview.providers.added, ["New"]);
  assert.deepEqual(preview.providers.removed, ["Old"]);
  assert.deepEqual(preview.counts.bindings, [1, 2]);
  assert.deepEqual(preview.counts.instructions, [0, 1]);
  assert.deepEqual(preview.counts.clients, [1, 0]);
  const text = JSON.stringify(preview);
  assert.equal(text.includes("sk-live-secret"), false);
  assert.equal(text.includes("hidden prompt"), false);
  assert.equal(text.includes("user:secret"), false);
  assert.equal(text.includes("tokenHash"), false);
});
