import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachPreviewBridge,
  type PreviewPort,
} from "../src/web/preview-bridge.js";
function fixture() {
  const replies: any[] = [];
  let closed = false;
  const port: PreviewPort = {
    onmessage: null,
    postMessage: (value) => {
      replies.push(value);
    },
    close: () => {
      closed = true;
    },
  };
  return {
    port,
    replies,
    closed: () => closed,
    emit: (data: unknown) =>
      port.onmessage?.(new MessageEvent("message", { data })),
  };
}
const tick = () => new Promise((r) => setImmediate(r));
test("preview bridge validates UTF-8 payloads, keys and IDs before issuing capabilities", async () => {
  const f = fixture();
  let calls = 0;
  const dispose = attachPreviewBridge(
    f.port,
    async () => {
      calls++;
      return { value: "ok" };
    },
    () => {},
  );
  f.emit({ type: "data", id: 0, method: "get", key: "tasks" });
  f.emit({ type: "data", id: 1, method: "get", key: "../foreign" });
  f.emit({
    type: "data",
    id: 2,
    method: "set",
    key: "tasks",
    value: "中".repeat(710000),
  });
  f.emit({ type: "data", id: 3, method: "deleteProject", key: "tasks" });
  f.emit({ type: "data", id: 4, method: "get", key: "tasks" });
  await tick();
  assert.equal(calls, 1);
  assert.equal(f.replies.filter((r) => r.error).length, 3);
  assert.equal(f.replies.at(-1).value, "ok");
  dispose();
});

test("preview bridge accepts namespaced projectData keys used by generated apps", async () => {
  const f = fixture();
  let key = "";
  const dispose = attachPreviewBridge(
    f.port,
    async (request) => {
      key = request.key;
      return { value: 12 };
    },
    () => {},
  );
  f.emit({
    type: "data",
    id: 1,
    method: "get",
    key: "neon-snake:best-score",
  });
  await tick();
  assert.equal(key, "neon-snake:best-score");
  assert.equal(f.replies[0].value, 12);
  dispose();
});
test("preview bridge caps concurrent operations and ignores duplicate pending IDs", async () => {
  const f = fixture();
  let calls = 0;
  const resolvers: Array<(value: {}) => void> = [];
  const dispose = attachPreviewBridge(
    f.port,
    () => {
      calls++;
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    },
    () => {},
  );
  for (let id = 1; id <= 10; id++)
    f.emit({ type: "data", id, method: "get", key: "tasks" });
  f.emit({
    type: "data",
    id: 1,
    method: "set",
    key: "tasks",
    value: "duplicate",
  });
  assert.equal(calls, 8);
  assert.equal(f.replies.length, 2);
  resolvers.forEach((resolve) => resolve({}));
  await tick();
  assert.equal(f.replies.filter((r) => r.id === 1).length, 1);
  dispose();
});
test("disposed preview bridge drops late results and subsequent operations", async () => {
  const f = fixture();
  let calls = 0;
  let resolve!: (v: {}) => void;
  const dispose = attachPreviewBridge(
    f.port,
    () => {
      calls++;
      return new Promise((r) => {
        resolve = r;
      });
    },
    () => {},
  );
  const oldHandler = f.port.onmessage!;
  f.emit({ type: "data", id: 1, method: "set", key: "tasks", value: [] });
  dispose();
  resolve({});
  oldHandler(
    new MessageEvent("message", {
      data: { type: "data", id: 2, method: "get", key: "tasks" },
    }),
  );
  await tick();
  assert.equal(calls, 1);
  assert.equal(f.replies.length, 0);
  assert.equal(f.closed(), true);
  assert.equal(f.port.onmessage, null);
});
test("preview bridge bounds data requests and runtime reporting per minute", async () => {
  const f = fixture();
  let calls = 0,
    errors = 0,
    time = 0;
  const dispose = attachPreviewBridge(
    f.port,
    async () => {
      calls++;
      return {};
    },
    () => {
      errors++;
    },
    () => time,
  );
  for (let id = 1; id <= 121; id++) {
    f.emit({ type: "data", id, method: "get", key: "tasks" });
    await tick();
  }
  for (let i = 0; i < 20; i++)
    f.emit({ type: "runtime-error", message: "failed" });
  assert.equal(calls, 120);
  assert.equal(errors, 10);
  time = 60000;
  f.emit({ type: "data", id: 122, method: "get", key: "tasks" });
  f.emit({ type: "runtime-error", message: "failed" });
  await tick();
  assert.equal(calls, 121);
  assert.equal(errors, 11);
  dispose();
});

test("host surfaces rejected storage even when generated app swallows its rejection", async () => {
  const f = fixture();
  const errors: string[] = [];
  const dispose = attachPreviewBridge(
    f.port,
    async () => {
      throw Error("private diagnostic must not reach the status banner");
    },
    (message) => errors.push(message),
  );
  f.emit({ type: "data", id: 1, method: "set", key: "tasks", value: [] });
  await tick();
  assert.deepEqual(errors, [
    "预览数据保存失败，请勿将当前改动视为已保存；请检查连接后重试。",
  ]);
  assert.ok(f.replies[0].error);
  for (let id = 2; id <= 20; id++) {
    f.emit({ type: "data", id, method: "get", key: "tasks" });
    await tick();
  }
  assert.equal(
    errors.length,
    10,
    "host failure banner uses the same bounded reporting budget",
  );
  dispose();
});

test("disposed preview never surfaces late storage failures into another version", async () => {
  const f = fixture();
  const errors: string[] = [];
  let reject!: (reason: Error) => void;
  const dispose = attachPreviewBridge(
    f.port,
    () =>
      new Promise((_resolve, r) => {
        reject = r;
      }),
    (message) => errors.push(message),
  );
  f.emit({ type: "data", id: 1, method: "set", key: "tasks", value: [] });
  dispose();
  reject(Error("connection lost"));
  await tick();
  assert.deepEqual(errors, []);
  assert.deepEqual(f.replies, []);
});
