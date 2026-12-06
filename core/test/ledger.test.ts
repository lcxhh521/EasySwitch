import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Ledger, summarize } from "../src/ledger.ts";
import { iconForBaseUrl, PRESETS } from "../src/presets.ts";
import type { GatewayLogEntry } from "../src/types.ts";

const NOW = new Date("2026-10-05T16:00:00+08:00");

function entry(at: string, over: Partial<GatewayLogEntry> = {}): GatewayLogEntry {
  return { at, model: "relay/m", providerId: "relay", route: "chat-translate", harness: "codex", status: 200, ms: 5, inputTokens: 100, outputTokens: 10, cachedTokens: 40, ...over };
}

test("the ledger appends numbers only and reads back by date", () => {
  const ledger = new Ledger(mkdtempSync(join(tmpdir(), "es-ledger-")));
  ledger.append(entry("2026-10-01T10:00:00+08:00"));
  ledger.append(entry("2026-10-05T10:00:00+08:00", { harness: "claude" }));
  assert.equal(ledger.read().length, 2);
  assert.equal(ledger.read(new Date("2026-10-03T00:00:00+08:00")).length, 1);
});

test("a 7-day summary has a slot for every day, quiet days included", () => {
  const summary = summarize([
    entry("2026-10-01T10:00:00+08:00"),
    entry("2026-10-05T09:00:00+08:00", { harness: "claude", providerId: "other", model: "other/m" }),
    entry("2026-10-05T09:30:00+08:00", { status: 502, inputTokens: undefined, outputTokens: undefined, cachedTokens: undefined }),
  ], "7d", NOW);
  assert.equal(summary.days.length, 7);
  assert.equal(summary.days[0]!.day, "2026-09-29");
  assert.equal(summary.days.at(-1)!.day, "2026-10-05");
  assert.equal(summary.days.at(-1)!.calls, 2);
  assert.deepEqual(
    { calls: summary.totals.calls, errors: summary.totals.errors, unmetered: summary.totals.unmetered, input: summary.totals.inputTokens },
    { calls: 3, errors: 1, unmetered: 1, input: 200 },
  );
  assert.equal(summary.cacheHitRate, 0.4);
  assert.deepEqual(Object.keys(summary.byProvider).sort(), ["other", "relay"]);
  assert.deepEqual(Object.keys(summary.byHarness).sort(), ["claude", "codex"]);
});

test("usage totals keep duration, route, retry, and dropped counts", () => {
  const summary = summarize([
    entry("2026-10-05T09:00:00+08:00", { ms: 100, attempt: 2, dropped: ["tool:web_search"] }),
    entry("2026-10-05T09:30:00+08:00", { ms: 50, route: "responses-native" }),
  ], "today", NOW);
  assert.equal(summary.totals.durationMs, 150);
  assert.equal(summary.totals.translated, 1);
  assert.equal(summary.totals.passthrough, 1);
  assert.equal(summary.totals.retries, 1);
  assert.equal(summary.totals.dropped, 1);
  assert.equal(summary.byProvider.relay?.durationMs, 150);
});

test("provider icons follow the host; only Ollama's port on localhost reads as Ollama", () => {
  assert.equal(iconForBaseUrl("https://api.deepseek.com/v1"), "deepseek-color");
  assert.equal(iconForBaseUrl("https://api.moonshot.cn/v1"), "kimi-color");
  assert.equal(iconForBaseUrl("http://127.0.0.1:11434/v1"), "ollama-color");
  assert.equal(iconForBaseUrl("http://127.0.0.1:10100/v1"), "newapi-color");
  assert.equal(iconForBaseUrl("https://my-res.openai.azure.com/openai/v1"), "openai", "a templated preset host matches by its tail");
  assert.equal(iconForBaseUrl("https://cf.api.fan/v1"), "packycode", "an imported provider on a preset host gets that brand");
  assert.equal(iconForBaseUrl("https://relay.example.com/v1", "星河中转"), "letter:星", "unknown relays get their own letter, not another brand's mark");
  assert.equal(iconForBaseUrl("not a url"), "newapi-color");
});

test("LongCat uses its published OpenAI and Anthropic addresses", () => {
  const preset = PRESETS.find(item => item.id === "longcat");
  assert.equal(preset?.baseUrl, "https://api.longcat.chat/openai/v1");
  assert.equal(preset?.anthropicBaseUrl, "https://api.longcat.chat/anthropic");
  assert.equal(preset?.defaultModel, "LongCat-2.5");
  assert.equal(preset?.icon.startsWith("letter:"), true);
});

test("GMI Cloud uses its published inference address", () => {
  const preset = PRESETS.find(item => item.id === "gmi");
  assert.equal(preset?.baseUrl, "https://api.gmi-serving.com/v1");
  assert.equal(preset?.defaultModel, "deepseek-ai/DeepSeek-V4-Pro");
  assert.equal(preset?.keyUrl, "https://console.gmicloud.ai/");
  assert.equal(preset?.icon.startsWith("letter:"), true);
});

test("every icon a preset names exists as a file, so no provider shows a broken or borrowed mark", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "icons");
  for (const preset of PRESETS) {
    if (preset.icon.startsWith("letter:")) continue;
    assert.ok(existsSync(join(dir, `${preset.icon}.svg`)), `${preset.id}: icons/${preset.icon}.svg`);
  }
  // Brands that have a mark must not share the generic relay mark with each other.
  const generic = PRESETS.filter(p => p.icon === "newapi-color").map(p => p.id);
  assert.deepEqual(generic, ["relay"], "only the custom relay entry uses the relay mark");
});

test("the icon manifest is current: run `node scripts/icon-manifest.mjs` after changing web/icons", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "icons");
  const before = readFileSync(join(dir, "manifest.json"), "utf8");
  execFileSync(process.execPath, [join(dir, "..", "..", "scripts", "icon-manifest.mjs")]);
  const after = readFileSync(join(dir, "manifest.json"), "utf8");
  assert.equal(after, before);
});
