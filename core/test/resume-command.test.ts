import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "../src/ledger.ts";
import { resumeCommand } from "../src/resume-command.ts";

test("a resume command names only the agent and model", () => {
  assert.equal(resumeCommand("codex", "relay/demo"), "es codex -m relay/demo");
  assert.equal(resumeCommand("claude", "pool/cheap"), "es claude -m pool/cheap");
  assert.equal(resumeCommand("codex", "bad model"), undefined);
  assert.equal(resumeCommand("Codex", "relay/demo"), undefined);
  assert.equal(resumeCommand("codex", "relay/demo;rm"), undefined);
  assert.equal(resumeCommand(undefined, "relay/demo"), undefined);
});

test("history keeps a resume command only when one agent used that model", () => {
  const summary = summarize([
    { at: "2026-11-30T01:00:00.000Z", model: "relay/demo", route: "chat-translate", status: 200, ms: 1, sessionId: "10", harness: "codex", costUsd: 0.1 },
    { at: "2026-11-30T01:01:00.000Z", model: "relay/demo", route: "chat-translate", status: 200, ms: 1, sessionId: "10", harness: "claude", costUsd: 0.1 },
    { at: "2026-11-30T01:02:00.000Z", model: "relay/other", route: "chat-translate", status: 200, ms: 1, sessionId: "11", harness: "claude", costUsd: 0.2 },
    { at: "2026-11-30T01:03:00.000Z", model: "bad model", route: "chat-translate", status: 200, ms: 1, sessionId: "12", harness: "claude", costUsd: 0.2 },
  ], "all", new Date("2026-11-30T12:00:00.000Z"));
  assert.equal(summary.sessionModels["10"]?.[0]?.resumeCommand, undefined);
  assert.equal(summary.sessionModels["11"]?.[0]?.resumeCommand, "es claude -m relay/other");
  assert.equal(summary.sessionModels["12"]?.[0]?.resumeCommand, undefined);
  assert.equal(JSON.stringify(summary).includes("es-session"), false);
});
