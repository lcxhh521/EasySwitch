import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeModelId } from "../src/catalog.ts";
import { applyModelShortlist, listExposedModels } from "../src/gateway.ts";
import { Store } from "../src/store.ts";

function store() {
  const saved = new Store(mkdtempSync(join(tmpdir(), "es-short-")));
  const base = { baseUrl: "http://127.0.0.1:9/v1", route: "chat-translate" as const, routePinned: true, streamUsage: false, createdAt: "2026-12-14T00:00:00.000Z" };
  saved.upsertProvider({ ...base, id: "ds", name: "DeepSeek", models: ["deepseek-chat", "deepseek-reasoner"] });
  saved.upsertProvider({ ...base, id: "other", name: "Other", models: ["other-model"] });
  return saved;
}

test("a shortlist is saved on the agent and cleared when empty", () => {
  const saved = store();
  const next = saved.setPrefs("codex", { shortlist: ["ds/deepseek-chat"] });
  assert.deepEqual(next.shortlist, ["ds/deepseek-chat"]);
  assert.deepEqual(saved.setPrefs("codex", { shortlist: [] }).shortlist, undefined);
});

test("a client's model menu keeps only the models it marked", () => {
  const saved = store();
  const full = listExposedModels(saved) as { data: Array<{ id: string }> };
  const short = applyModelShortlist(full, ["ds/deepseek-chat"], false) as { data: Array<{ id: string }> };
  assert.deepEqual(short.data.map(item => item.id).sort(), ["deepseek-chat", "ds/deepseek-chat"].sort());
  const claude = listExposedModels(saved, true) as { data: Array<{ id: string }> };
  const kept = applyModelShortlist(claude, ["other/other-model"], true) as { data: Array<{ id: string }> };
  assert.deepEqual(kept.data.map(item => item.id), [claudeModelId("other", "other-model")]);
  assert.equal(applyModelShortlist(full, ["missing/nope"], false), full);
});
