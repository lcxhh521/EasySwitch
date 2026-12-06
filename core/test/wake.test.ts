import assert from "node:assert/strict";
import test from "node:test";
import { stopWake, syncWake, wakeRunning } from "../src/wake.ts";

test("keep-awake starts a process and stops it again", () => {
  stopWake();
  syncWake(true, { command: "/bin/sleep", args: ["30"] });
  assert.equal(wakeRunning(), true);
  syncWake(true, { command: "/bin/sleep", args: ["30"] });
  assert.equal(wakeRunning(), true);
  syncWake(false, { command: "/bin/sleep", args: ["30"] });
  assert.equal(wakeRunning(), false);
});
