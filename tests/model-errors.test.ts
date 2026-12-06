import test from "node:test";
import assert from "node:assert/strict";
import { modelRequestError } from "../src/model-errors.js";

test("model network failures explain preserved versions and uncertain dispatch without retrying", () => {
  const network = modelRequestError(
    new TypeError("fetch failed"),
    false,
    false,
  ) as Error;
  assert.match(network.message, /连接失败/);
  assert.match(network.message, /已有版本不受影响/);
  assert.match(network.message, /可能已被供应商处理/);
  assert.match(network.message, /手动重试/);
  assert.doesNotMatch(network.message, /fetch failed/);
  const timeout = modelRequestError(new Error("aborted"), false, true) as Error;
  assert.match(timeout.message, /超时/);
  const interrupted = modelRequestError(
    new Error("aborted"),
    true,
    true,
  ) as Error;
  assert.match(interrupted.message, /中断/);
  const validation = new Error("HTML 含不允许的活动内容或跳转");
  assert.equal(modelRequestError(validation, false, false), validation);
  const provider = new Error("模型服务返回 HTTP 429");
  assert.equal(modelRequestError(provider, false, false), provider);
});
