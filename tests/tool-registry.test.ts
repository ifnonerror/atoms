import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { ToolRegistry } from "../src/tool-registry.js";
const allowed = () => ({
  permissions: new Set<"artifact:validate">(["artifact:validate"]),
  signal: new AbortController().signal,
});
test("registry validates input and permission before deterministic execution", async () => {
  const r = new ToolRegistry();
  let called = 0;
  const tool = {
    input: z.object({ value: z.number().int() }),
    permission: "artifact:validate" as const,
    sideEffect: "none" as const,
    timeoutMs: 100,
    execute: async (i: { value: number }) => {
      called++;
      return i.value + 1;
    },
  };
  r.register("test.check", tool);
  assert.deepEqual(r.describe(), [
    {
      name: "test.check",
      permission: "artifact:validate",
      sideEffect: "none",
      timeoutMs: 100,
    },
  ]);
  assert.throws(() => r.register("test.check", tool), /重复/);
  await assert.rejects(r.execute("absent", {}, allowed()), /未实现/);
  await assert.rejects(
    r.execute(
      "test.check",
      { value: 1 },
      { ...allowed(), permissions: new Set() },
    ),
    /权限/,
  );
  await assert.rejects(r.execute("test.check", { value: "1" }, allowed()));
  assert.equal(called, 0);
  assert.equal(await r.execute("test.check", { value: 1 }, allowed()), 2);
  assert.equal(called, 1);
});
test("registry bounds await time, propagates abort and never starts already aborted work", async () => {
  const r = new ToolRegistry();
  let aborted = false,
    called = 0;
  r.register("slow.check", {
    input: z.null(),
    permission: "artifact:validate",
    sideEffect: "none",
    timeoutMs: 20,
    execute: async (_, context) => {
      called++;
      return new Promise((resolve) =>
        context.signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve(null);
          },
          { once: true },
        ),
      );
    },
  });
  await assert.rejects(r.execute("slow.check", null, allowed()), /超时/);
  assert.equal(aborted, true);
  assert.equal(called, 1);
  const c = new AbortController();
  c.abort(Error("test abort"));
  await assert.rejects(
    r.execute("slow.check", null, { ...allowed(), signal: c.signal }),
    /test abort/,
  );
  assert.equal(called, 1);
});
