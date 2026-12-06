import assert from "node:assert/strict";
import test from "node:test";
import { sessionFromAuth, sessionFromHeaders, sessionIdFromText } from "../src/session-id.ts";

const token = "es-session-claude-123e4567-e89b-12d3-a456-426614174000";

test("a launch token becomes a stable session id that is not the token", () => {
  const fromHeader = sessionFromAuth("Bearer " + token);
  const fromCommand = sessionIdFromText("claude --settings {\"ANTHROPIC_AUTH_TOKEN\":\"" + token + "\"}");
  assert.equal(fromHeader, fromCommand);
  assert.equal(fromHeader, sessionFromHeaders({ "x-easyswitch-session": token }));
  assert.equal(fromHeader?.length, 12);
  assert.doesNotMatch(fromHeader ?? "", /123e4567|es-session|claude/);
  assert.equal(sessionFromAuth("Bearer sk-live"), undefined);
  assert.equal(sessionFromAuth("es-session-hermes-private"), undefined);
});
