import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { detectAgents, versionFromPlist, type AgentInfo } from "../src/agents.ts";

const agent = (paths: string[]): AgentInfo => ({
  id: "demo", name: "Demo", vendor: "Demo", kind: "desktop", support: "open",
  protocols: [], icon: "letter:D", note: "只检测", paths,
});

test("a plist version is the short string, not the build", () => {
  const text = `<plist><dict><key>CFBundleShortVersionString</key><string>1.2.3</string><key>CFBundleVersion</key><string>99</string></dict></plist>`;
  assert.equal(versionFromPlist(text), "1.2.3");
  assert.equal(versionFromPlist("<plist></plist>"), undefined);
});

test("an installed app reports its bundle version without being launched", async () => {
  const root = mkdtempSync(join(tmpdir(), "es-app-"));
  const app = join(root, "Demo.app");
  mkdirSync(join(app, "Contents"), { recursive: true });
  writeFileSync(join(app, "Contents", "Info.plist"), `<?xml version="1.0"?><plist><dict><key>CFBundleShortVersionString</key><string>2.4.0</string></dict></plist>`);
  const link = join(root, "demo-bin");
  symlinkSync(join(app, "Contents", "MacOS"), link);
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  const direct = await detectAgents([agent([app])]);
  assert.equal(direct[0]?.installed, true);
  assert.equal(direct[0]?.version, "2.4.0");
  const linked = await detectAgents([agent([link])]);
  assert.equal(linked[0]?.version, "2.4.0");
  const plain = join(root, "plain-bin");
  writeFileSync(plain, "plain");
  const loose = await detectAgents([agent([plain])]);
  assert.equal(loose[0]?.installed, true);
  assert.equal(loose[0]?.version, undefined);
});
