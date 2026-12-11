import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { spendAlert } from "../src/ledger.ts";
import { createSecretStore } from "../src/secrets.ts";
import { createEasySwitchServer } from "../src/server.ts";
import { Store } from "../src/store.ts";

test("a spend alert compares today's estimate with the user's line", () => {
  assert.equal(spendAlert(1, undefined), undefined);
  assert.equal(spendAlert(1, 0), undefined);
  assert.deepEqual(spendAlert(1.2, 2), { todayUsd: 1.2, limit: 2, over: false });
  assert.deepEqual(spendAlert(2, 2), { todayUsd: 2, limit: 2, over: true });
  assert.deepEqual(spendAlert(Number.NaN, 2), { todayUsd: 0, limit: 2, over: false });
});

test("the reminder is saved in dollars and a bad value is refused", async () => {
  process.env.EASYSWITCH_SECRETS = "memory";
  const dir = mkdtempSync(join(tmpdir(), "es-alert-"));
  const port = await new Promise<number>(resolve => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const found = (probe.address() as { port: number }).port;
      probe.close(() => resolve(found));
    });
  });
  const server = createEasySwitchServer({ store: new Store(dir), secrets: createSecretStore(), port });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", () => resolve()));
  try {
    const headers = { "content-type": "application/json", "x-easyswitch": "1" };
    const rejected = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ spendAlertUsd: -1 }) });
    assert.equal(rejected.status, 400);
    const saved = await (await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ spendAlertUsd: 1.239 }) })).json() as { spendAlertUsd?: number };
    assert.equal(saved.spendAlertUsd, 1.24);
    const usage = await (await fetch(`http://127.0.0.1:${port}/api/usage?range=today`)).json() as { spendAlert?: { limit: number; over: boolean } };
    assert.equal(usage.spendAlert?.limit, 1.24);
    assert.equal(usage.spendAlert?.over, false);
    assert.equal(readFileSync(join(dir, "state.json"), "utf8").includes("1.24"), true);
    const cleared = await (await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers, body: JSON.stringify({ spendAlertUsd: "" }) })).json() as { spendAlertUsd?: number };
    assert.equal(cleared.spendAlertUsd, undefined);
    const after = await (await fetch(`http://127.0.0.1:${port}/api/usage?range=today`)).json() as { spendAlert?: unknown };
    assert.equal(after.spendAlert, undefined);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
