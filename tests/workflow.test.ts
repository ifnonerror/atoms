import { test } from "node:test";
import assert from "node:assert/strict";
import { fixedWorkflow } from "../src/workflow.js";
import type { ArtifactHandler } from "../src/handlers.js";
const artifact = {
  kind: "web_app" as const,
  schemaVersion: 1 as const,
  title: "fixture",
  html: "<main>test</main>",
  css: "",
  js: "",
};
function fixture(signal = new AbortController().signal) {
  const order: string[] = [];
  const handler = {
    kind: "web_app",
    generationInstructions: "fixture",
    prepare: async () => {
      order.push("prepare");
      return {
        kind: "web_app",
        system: "",
        messages: [],
        availableImages: new Set<string>(),
      };
    },
    generate: async () => {
      order.push("generate");
      return { artifact, usage: { input_tokens: 1 } };
    },
    validate: async () => {
      order.push("validate");
      return { artifact, checks: [] };
    },
    preparePreview: () => artifact,
  } as ArtifactHandler;
  return {
    order,
    context: {
      handler,
      project: { id: "fixture", kind: "web_app" },
      input: {},
      base: null,
      signal,
      run: { id: "run", claim: "claim" },
      transition: async (s: string) => {
        order.push(s);
      },
    },
  };
}
test("fixed strategy prepares before dispatch, validates once and retains usage", async () => {
  const { context, order } = fixture();
  const result = await fixedWorkflow.execute(context);
  assert.deepEqual(order, [
    "prepare",
    "generating",
    "generate",
    "validating",
    "validate",
  ]);
  assert.deepEqual(result.usage, { input_tokens: 1 });
});
test("fixed strategy stops on lost execution rights without calling provider or retrying", async () => {
  const f = fixture();
  f.context.transition = async () => {
    throw Error("lease lost");
  };
  await assert.rejects(() => fixedWorkflow.execute(f.context), /lease lost/);
  assert.deepEqual(f.order, ["prepare"]);
  const c = new AbortController();
  c.abort(Error("stopped"));
  const a = fixture(c.signal);
  await assert.rejects(() => fixedWorkflow.execute(a.context), /stopped/);
  assert.deepEqual(a.order, []);
});
