import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importLocal, localCandidates, readLocalSource } from "../src/local-import.ts";
import { createSecretStore } from "../src/secrets.ts";
import { Store } from "../src/store.ts";

process.env.EASYSWITCH_SECRETS = "memory";

const claude = JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://relay.example.com/v1", ANTHROPIC_AUTH_TOKEN: "sk-claude-secret-0001", ANTHROPIC_MODEL: "sonnet" } });
const codex = [
  "model_provider = \"deepseek\"",
  "",
  "[model_providers.deepseek]",
  "name = \"DeepSeek\"",
  "base_url = \"https://api.deepseek.com/v1\"",
  "api_key = \"sk-codex-secret-0002\"",
  "",
  "[model_providers.local]",
  "name = \"Local\"",
  "base_url = \"http://127.0.0.1:18765/v1\"",
  "api_key = \"sk-local\"",
  "",
  "[model_providers.envonly]",
  "name = \"Env\"",
  "base_url = \"https://env.example.com/v1\"",
  "env_key = \"OPENAI_API_KEY\"",
].join("\n");
const ccClaude = JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://cc.example.com/v1/", ANTHROPIC_API_KEY: "sk-cc-secret-0003" } });
const ccCodex = JSON.stringify({ auth: { OPENAI_API_KEY: "sk-cc-codex-0004" }, config: "model_provider = \"relay\"\n[model_providers.relay]\nbase_url = \"https://relay.example/chat/completions\"\n" });

function source() {
  return {
    claudeSettings: claude,
    codexConfig: codex,
    ccSwitch: [
      { id: "c1", appType: "claude", name: "我的中转", settings: ccClaude },
      { id: "x1", appType: "codex", name: "Relay", settings: ccCodex },
    ],
  };
}

test("candidates show what can be imported and never include a key", () => {
  const rows = localCandidates(source());
  const dumped = JSON.stringify(rows);
  assert.equal(dumped.includes("sk-"), false);
  const claudeRow = rows.find(row => row.id === "claude");
  assert.equal(claudeRow?.baseUrl, "https://relay.example.com/v1");
  assert.equal(claudeRow?.skipReason, undefined);
  const deepseek = rows.find(row => row.id === "codex:deepseek");
  assert.equal(deepseek?.name, "Codex · DeepSeek");
  assert.equal(deepseek?.skipReason, undefined);
  assert.match(rows.find(row => row.id === "codex:local")?.skipReason ?? "", /本机/);
  assert.match(rows.find(row => row.id === "codex:envonly")?.skipReason ?? "", /密钥/);
  const cc = rows.find(row => row.id === "cc-switch:claude:c1");
  assert.equal(cc?.baseUrl, "https://cc.example.com/v1");
  assert.equal(cc?.origin, "cc-switch");
  const relay = rows.find(row => row.id === "cc-switch:codex:x1:relay");
  assert.equal(relay?.baseUrl, "https://relay.example");
  assert.equal(relay?.skipReason, undefined);
});

test("import saves only the checked rows and keeps the key out of state", async () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-local-store-")));
  const secrets = createSecretStore();
  const result = await importLocal(["claude", "codex:envonly", "missing"], source(), store, secrets, async () => ({ models: ["live"] }));
  assert.equal(result.imported.length, 1);
  assert.equal(result.imported[0]?.id, "claude");
  assert.equal(await secrets.get(result.imported[0]!.providerId), "sk-claude-secret-0001");
  assert.equal(store.provider(result.imported[0]!.providerId)?.anthropicBaseUrl, "https://relay.example.com/v1");
  assert.deepEqual(store.provider(result.imported[0]!.providerId)?.models, ["live"]);
  assert.equal(JSON.stringify(store.providers()).includes("sk-"), false);
  assert.equal(result.failed.length, 2);
});

test("a CC Switch database is only read", () => {
  const dir = mkdtempSync(join(tmpdir(), "es-cc-db-"));
  const db = join(dir, "cc-switch.db");
  execFileSync("python3", ["-c", "import sqlite3,sys\ncon=sqlite3.connect(sys.argv[1])\ncon.execute('CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT)')\ncon.execute('INSERT INTO providers VALUES (?,?,?,?)', ('p', 'claude', 'Zen', '{\\\"env\\\":{\\\"ANTHROPIC_BASE_URL\\\":\\\"https://zen.example/v1\\\",\\\"ANTHROPIC_AUTH_TOKEN\\\":\\\"sk-db-secret\\\"}}'))\ncon.commit()", db]);
  const before = statSync(db).mtimeMs;
  const rows = localCandidates(readLocalSource({ claude: join(dir, "missing.json"), codex: join(dir, "missing.toml"), ccSwitch: db }));
  assert.equal(statSync(db).mtimeMs, before);
  assert.equal(rows[0]?.baseUrl, "https://zen.example/v1");
  assert.equal(JSON.stringify(rows).includes("sk-db-secret"), false);
});
