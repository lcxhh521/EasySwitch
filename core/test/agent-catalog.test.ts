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
  const found: Record<string, { bins?: string[]; apps?: string[] }> = {
    "cc-haha": { bins: ["cc-haha"], apps: ["Claude Code Haha"] },
    "claude-science": { bins: ["claude-science"], apps: ["Claude Science"] },
    dim: { bins: ["dima"] },
    openchamber: { bins: ["openchamber"], apps: ["OpenChamber"] },
    "copilot-app": { apps: ["GitHub Copilot"] },
    "t3-code": { apps: ["T3 Code", "T3 Code (Alpha)"] },
    alma: { apps: ["Alma"] },
    aionui: { apps: ["AionUi"] },
    agy: { bins: ["agy"] },
    astrbot: { bins: ["astrbot"] },
    commandcode: { bins: ["command-code"] },
    empryo: { bins: ["empryo"] },
    jcode: { bins: ["jcode"] },
    kigi: { bins: ["kigi"] },
    mothx: { bins: ["mothx"] },
    penguin: { bins: ["penguin"] },
    qwenpaw: { bins: ["qwenpaw"] },
    shelley: { bins: ["shelley"] },
    miniq: { bins: ["miniq"] },
    hanako: { apps: ["HanaAgent"] },
    kirocrew: { apps: ["KiroCrew", "Kiro Crew"] },
    liveagent: { apps: ["LiveAgent"] },
    newmax: { apps: ["NewMax"] },
    openbot: { apps: ["OpenBot"] },
    openmausbot: { apps: ["OpenMausBot"] },
    openpencil: { apps: ["OpenPencil"] },
    "pi-desktop": { apps: ["PI-Desktop"] },
    popagent: { apps: ["PopAgent"] },
    tinycast: { apps: ["Tinycast"] },
    cindy: { apps: ["Cindy"] },
    "workbuddy-ai": { apps: ["WorkBuddy AI"] },
    mimocode: { bins: ["mimo"] },
    deveco: { bins: ["deveco"] },
    aside: { bins: ["aside"] },
    paimon: { bins: ["paimon"] },
    "qoder-cn": { bins: ["qoderclicn", "qodercn"] },
    bub: { bins: ["bub"] },
    ante: { bins: ["ante"] },
    pencil: { apps: ["Pencil", "pen.dev"] },
    lody: { apps: ["Lody", "Lody OSS", "Lody Nightly"] },
    paseo: { apps: ["Paseo"] },
    feynman: { bins: ["feynman"] },
    "prime-agent": { bins: ["prime-agent"] },
    omo: { bins: ["omo"] },
    "tuanjie-cowork": { apps: ["Tuanjie Cowork"] },
    "craft-agents": { bins: ["craft-agents"], apps: ["Craft Agents"] },
  };
  for (const [id, expect] of Object.entries(found)) {
    const agent = AGENTS.find(item => item.id === id);
    assert.ok(agent, id);
    assert.equal(agent?.support, "open");
    assert.equal(agent?.protocols.length, 0);
    assert.match(agent?.note ?? "", /只检测并打开/);
    assert.equal(agent?.paths, undefined);
    assert.deepEqual(agent?.bins, expect.bins);
    assert.deepEqual(agent?.apps, expect.apps);
  }
});
