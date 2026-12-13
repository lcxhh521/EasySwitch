import assert from "node:assert/strict";
import test from "node:test";
import { imageProblem, replaceImages } from "../src/vision-text.ts";

const png = "data:image/png;base64,aaaa";

test("a chat image becomes text and a local file is refused", async () => {
  assert.equal(imageProblem("file:///tmp/a.png"), "这张图片的地址不能用来看图");
  const seen: string[] = [];
  const replaced = await replaceImages({
    messages: [{ role: "user", content: [
      { type: "text", text: "看" },
      { type: "image_url", image_url: { url: png } },
      { type: "image_url", image_url: { url: "file:///tmp/a.png" } },
    ] }],
  }, "chat", async url => { seen.push(url); return "一个红点"; });
  assert.deepEqual(seen, [png]);
  const content = (replaced.body.messages as Array<{ content: Array<{ text?: string }> }>)[0]!.content;
  assert.equal(content[1]!.text, "图片说明：一个红点");
  assert.equal(content[2]!.text, "这张图片的地址不能用来看图");
  assert.equal(replaced.count, 2);
});

test("anthropic and responses images use their own text parts", async () => {
  const anthropic = await replaceImages({
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "aaaa" } }] }],
  }, "anthropic", async () => "图");
  const anthropicPart = (anthropic.body.messages as Array<{ content: Array<{ type: string; text: string }> }>)[0]!.content[0]!;
  assert.equal(anthropicPart.type, "text");
  assert.equal(anthropicPart.text, "图片说明：图");

  const responses = await replaceImages({
    input: [{ type: "message", content: [{ type: "input_image", image_url: "https://example.com/a.png" }] }],
  }, "responses", async url => url);
  const part = ((responses.body.input as Array<{ content: Array<{ type: string; text: string }> }>)[0]!.content[0])!;
  assert.equal(part.type, "input_text");
  assert.match(part.text, /https:\/\/example.com\/a.png/);
});
