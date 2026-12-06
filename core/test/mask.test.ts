import assert from "node:assert/strict";
import test from "node:test";
import { maskText, redactText, restoreStream, restoreText } from "../src/mask.ts";

test("literals are replaced and restored, and a block rule stops the request", async () => {
  const masked = maskText("hello user@example.com and user@example.com", [
    { id: "1", find: "user@example.com" },
    { id: "2", find: "nope" },
  ]);
  assert.equal(masked.blocked, undefined);
  assert.equal(masked.text.includes("user@example.com"), false);
  assert.equal(restoreText(masked.text, masked.vault), "hello user@example.com and user@example.com");
  const blocked = maskText("token sk-live-secret-value", [{ id: "stop", find: "sk-live-secret-value", block: true }]);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.text, "token sk-live-secret-value");
  const chunks = ["pre [[es-", "0]] post"];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  const restored = restoreStream(stream, [["[[es-0]]", "secret-value"]]);
  const text = await new Response(restored).text();
  assert.equal(text, "pre secret-value post");
});

test("a redact rule stays hidden in the request and the reply", async () => {
  const rules = [{ id: "w", find: "secret-word", redact: true }];
  const masked = maskText("see secret-word please", rules);
  assert.equal(masked.text, "see *** please");
  assert.equal(masked.vault.length, 0);
  assert.equal(redactText("the model said secret-word", rules), "the model said ***");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("said secret-"));
      controller.enqueue(new TextEncoder().encode("word back"));
      controller.close();
    },
  });
  assert.equal(await new Response(restoreStream(stream, [], rules)).text(), "said *** back");
});
