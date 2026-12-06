import test from "node:test";
import assert from "node:assert/strict";
import { parseModelJson } from "../src/schema.js";
const valid = {
  kind: "web_app",
  schemaVersion: 1,
  title: "测试",
  html: "<main>hello</main>",
  css: "",
  js: "",
};
test("malformed model JSON fails closed with an actionable message, not parser internals", () => {
  for (const text of [
    JSON.stringify(valid) + " trailing commentary",
    '{"kind":',
    JSON.stringify(valid) + JSON.stringify(valid),
  ]) {
    assert.throws(
      () => parseModelJson(text),
      /模型输出不是完整有效的 JSON.*已有版本不受影响.*手动重试/,
    );
  }
  assert.deepEqual(
    parseModelJson("```json\n" + JSON.stringify(valid) + "\n```"),
    valid,
  );
  assert.throws(() =>
    parseModelJson(JSON.stringify({ ...valid, kind: "video" })),
  );
});
