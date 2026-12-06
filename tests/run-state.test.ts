import assert from "node:assert/strict";
import { test } from "node:test";
import { activeRunId, projectSaveLabel } from "../src/web/run-state.js";

test("run state prefers terminal run status over stale active pointer", () => {
  assert.equal(
    activeRunId({
      active_run: "run-1",
      run: { id: "run-1", status: "failed" },
    }),
    null,
  );
  assert.equal(
    activeRunId({
      active_run: null,
      run: { id: "run-2", status: "running" },
    }),
    "run-2",
  );
  assert.equal(activeRunId({ active_run: "run-3", run: null }), "run-3");
  assert.equal(activeRunId(null), null);
});

test("project save label never claims a failed empty project is saved", () => {
  assert.equal(
    projectSaveLabel(
      { current_version: null, run: { status: "failed" } },
      null,
    ),
    "任务失败",
  );
  assert.equal(
    projectSaveLabel({ current_version: "v1", run: null }, null),
    "✓ 项目已保存",
  );
  assert.equal(
    projectSaveLabel({ current_version: "v1", run: null }, "run-1"),
    "任务进行中",
  );
  assert.equal(
    projectSaveLabel({ current_version: null }, null),
    "尚未生成版本",
  );
});
