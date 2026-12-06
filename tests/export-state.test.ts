import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeExportJob, type ExportJob } from "../src/web/export-state.js";
const job = (overrides: Partial<ExportJob> = {}): ExportJob => ({
  id: "a",
  version_id: "v1",
  status: "queued",
  error: null,
  request_seq: "9007199254740992",
  revision: 0,
  created_at: "2026-12-05T00:00:00.000Z",
  ...overrides,
});
test("export responses merge by server request order and monotonic state revision", () => {
  const queued = job(),
    running = job({ status: "running", revision: 1 }),
    done = job({ status: "succeeded", revision: 2 });
  assert.equal(mergeExportJob(null, queued), queued);
  assert.equal(mergeExportJob(queued, running), running);
  assert.equal(mergeExportJob(done, running), done);
  assert.equal(mergeExportJob(done, queued), done);
  assert.equal(mergeExportJob(done, null), done);
  const other = job({
    id: "b",
    version_id: "v2",
    request_seq: "9007199254740993",
  });
  assert.equal(mergeExportJob(done, other), other);
  assert.equal(mergeExportJob(other, done), other);
  // A retry may legitimately move failed -> queued, without status-rank heuristics.
  const failed = job({ status: "failed", revision: 4 });
  const retry = job({ request_seq: "9007199254740994", revision: 5 });
  assert.equal(mergeExportJob(failed, retry), retry);
  // Re-requesting a cached older version is the newest user intent too.
  const cached = job({
    status: "succeeded",
    request_seq: "9007199254740995",
    revision: 6,
  });
  assert.equal(mergeExportJob(other, cached), cached);
});
test("migration-era exports have deterministic tie ordering", () => {
  const a = job({ request_seq: "0" });
  const b = job({ id: "b", request_seq: "0" });
  assert.equal(mergeExportJob(a, b), b);
  assert.equal(mergeExportJob(b, a), b);
  const later = job({
    request_seq: "0",
    created_at: "2026-12-06T00:00:00.000Z",
  });
  assert.equal(mergeExportJob(b, later), later);
});
