import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { instructionText, withChatInstruction, withMessagesInstruction, withResponsesInstruction } from "../src/instructions.ts";
import { Store } from "../src/store.ts";

test("an instruction is added once and stays off when none is chosen", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "es-instruction-")));
  store.saveInstructions([{ id: "focus", name: "Focus", text: "Be brief." }]);
  assert.equal(instructionText(store, "codex"), "");
  store.setPrefs("codex", { instructionId: "focus" });
  assert.equal(instructionText(store, "codex"), "Be brief.");
  const chat = withChatInstruction({ messages: [{ role: "system", content: "Stay" }, { role: "user", content: "Hi" }] }, "Be brief.");
  assert.equal(chat.messages[0]?.content, "Be brief.\n\nStay");
  const responses = withResponsesInstruction({ instructions: "Stay", input: "Hi" }, "Be brief.");
  assert.equal(responses.instructions, "Be brief.\n\nStay");
  const messages = withMessagesInstruction({ system: [{ type: "text", text: "Stay" }], messages: [] }, "Be brief.");
  assert.equal((messages.system as Array<{ text: string }>)[0]?.text, "Be brief.");
  assert.equal(withChatInstruction({ messages: [{ role: "user", content: "Hi" }] }, "").messages.length, 1);
});
