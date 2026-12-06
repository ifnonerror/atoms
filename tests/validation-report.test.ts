import { test } from "node:test";
import assert from "node:assert/strict";
import { bindValidationReport } from "../src/validation-report.js";
const vid = "75caf879-7c6c-4fc6-979f-85b3fd704396";
test("check reports bind immutable version/time and never fabricate evidence for unrun checks", () => {
  const input = [
    {
      scope: "结构",
      status: "passed",
      detail: "schema parsed",
      versionId: "forged",
      time: "forged",
      evidence: { kind: "fake" },
    },
    { scope: "交互", status: "not_run", detail: "not tested" },
  ];
  const result = bindValidationReport(input, vid, "2026-12-05T06:00:00.000Z");
  assert.equal(result[0].versionId, vid);
  assert.equal(result[0].time, "2026-12-05T06:00:00.000Z");
  assert.deepEqual(result[0].evidence, {
    kind: "deterministic-check",
    checker: "结构",
    result: "schema parsed",
  });
  assert.equal(result[1].evidence, null);
  assert.equal(input[0].versionId, "forged");
  assert.throws(() => bindValidationReport([input[0], input[0]], vid), /重复/);
  assert.throws(() => bindValidationReport(input, "bad-id"));
  assert.throws(() => bindValidationReport(input, vid, "bad-time"));
  assert.throws(() =>
    bindValidationReport(
      [{ scope: "结构", status: "invented", detail: "x" }],
      vid,
    ),
  );
});
