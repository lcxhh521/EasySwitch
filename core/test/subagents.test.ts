import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { augmentedPreface } from "../src/instructions.ts";
import { Store } from "../src/store.ts";
import { subagentBlock } from "../src/subagents.ts";

test("a subagent is added only for the agent that selected it", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-subagent-")));
  store.saveSubagents([{ id: "reviewer", name: "Reviewer", description: "Review a diff", text: "Look for bugs." }]);
  assert.equal(subagentBlock(store, "codex"), "");
  store.setPrefs("codex", { subagentIds: ["missing", "reviewer"] });
  const block = subagentBlock(store, "codex");
  assert.match(block, /not written into the agent's own files/);
  assert.match(block, /# Reviewer/);
  assert.match(block, /Look for bugs/);
  assert.equal(subagentBlock(store, "claude"), "");
  assert.match(augmentedPreface(store, "codex"), /# Reviewer/);
  store.saveSubagents([]);
  assert.equal(store.prefs("codex").subagentIds, undefined);
});
