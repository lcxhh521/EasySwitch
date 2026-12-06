import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decryptBackup, encryptBackup } from "../src/backup.ts";
import { Store } from "../src/store.ts";
import type { Provider } from "../src/types.ts";

test("a backup round-trips and hides the provider name", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-backup-")));
  const now = new Date().toISOString();
  const provider = {
    id: "relay", name: "SuperSecretRelay", baseUrl: "http://127.0.0.1:1/v1", models: ["m"],
    route: "chat-translate", routePinned: false, streamUsage: true, createdAt: now,
  } as Provider;
  store.upsertProvider(provider);
  const file = encryptBackup(JSON.stringify(store.snapshot()), "correct-horse");
  const packed = JSON.stringify(file);
  assert.equal(packed.includes("SuperSecretRelay"), false);
  const restored = JSON.parse(decryptBackup(file, "correct-horse")) as { providers: Array<{ name: string }> };
  assert.equal(restored.providers[0]?.name, "SuperSecretRelay");
  assert.throws(() => decryptBackup(file, "wrong-password"));
  assert.throws(() => encryptBackup("{}", "short"));
});
