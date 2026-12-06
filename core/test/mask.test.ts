import assert from "node:assert/strict";
import test from "node:test";
import { maskText, restoreStream, restoreText } from "../src/mask.ts";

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
