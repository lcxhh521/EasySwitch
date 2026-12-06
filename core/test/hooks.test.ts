import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hookEffect, hooksFor, userText } from "../src/hooks.ts";
import { Store } from "../src/store.ts";

test("a hook sees user text and can block or add a note", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-hook-")));
  store.saveHooks([
    { id: "stop", name: "Stop prod", match: "production", action: "block" },
    { id: "care", name: "Careful", match: "deploy", action: "note", note: "Double-check the target." },
  ]);
  const body = { messages: [{ role: "system", content: "production" }, { role: "user", content: "deploy the app" }] };
  assert.equal(userText(body).includes("production"), false);
  assert.equal(hookEffect(hooksFor(store, "codex"), userText(body)).note, "");
  store.setPrefs("codex", { hookIds: ["care", "stop"] });
  assert.equal(hookEffect(hooksFor(store, "codex"), userText(body)).note, "Double-check the target.");
  assert.equal(hookEffect(hooksFor(store, "codex"), "deploy production").block, "Stop prod");
  store.saveHooks([]);
  assert.equal(store.prefs("codex").hookIds, undefined);
});
