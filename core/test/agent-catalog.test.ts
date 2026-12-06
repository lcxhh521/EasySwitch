import assert from "node:assert/strict";
import test from "node:test";
import { AGENTS } from "../src/agents.ts";

test("closed clients are detected without claiming a config override", () => {
  const ids = AGENTS.map(agent => agent.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ["claude-desktop", "zed", "vscode", "vscode-insiders", "vscodium", "grok-app", "raycast", "cherry-studio"]) {
    const agent = AGENTS.find(item => item.id === id);
    assert.ok(agent, id);
    assert.equal(agent?.support, "open");
    assert.equal(agent?.protocols.length, 0);
    assert.match(agent?.note ?? "", /只检测并打开/);
    assert.equal(agent?.paths, undefined);
  }
});
