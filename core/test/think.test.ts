import assert from "node:assert/strict";
import test from "node:test";
import { ThinkFilter, applyThinkMessage, finishVisibleChunk, prepareVisibleDelta, stripThink } from "../src/think.ts";

test("think tags can be removed or shown without changing a kept reply", () => {
  assert.equal(stripThink("Before <think>secret</think> after"), "Before  after");
  assert.equal(stripThink("Before <think>secret"), "Before ");
  const kept = { content: "Before <think>secret</think> after", reasoning_content: "secret" };
  applyThinkMessage(kept, "keep");
  assert.equal(kept.content, "Before <think>secret</think> after");
  const stripped = { content: "Before <think>secret</think> after" };
  applyThinkMessage(stripped, "strip");
  assert.equal(stripped.content, "Before  after");
  const shown = { content: "answer", reasoning_content: "hidden" };
  applyThinkMessage(shown, "show");
  assert.equal(shown.content, "<think>\nhidden\n</think>\nanswer");
  const already = { content: "<think>hidden</think>\nanswer", reasoning_content: "hidden" };
  applyThinkMessage(already, "show");
  assert.equal(already.content, "<think>hidden</think>\nanswer");

  const filter = new ThinkFilter("strip");
  const text = "Before <think>secret</think> after";
  let streamed = "";
  for (let i = 0; i < text.length; i += 4) streamed += filter.content(text.slice(i, i + 4));
  streamed += filter.finish();
  assert.equal(streamed, "Before  after");

  const show = new ThinkFilter("show");
  const chunk: Record<string, unknown> = { choices: [{ delta: { reasoning_content: "hidden", content: "answer" } }] };
  prepareVisibleDelta(show, chunk);
  const tail = finishVisibleChunk(show);
  const choice = (chunk.choices as Array<{ delta: { content: string } }>)[0];
  assert.ok(choice);
  const delta = choice.delta.content;
  assert.equal(delta + ((tail?.choices as Array<{ delta: { content: string } }> | undefined)?.[0]?.delta.content ?? ""), "<think>\nhidden\n</think>\nanswer");
});
