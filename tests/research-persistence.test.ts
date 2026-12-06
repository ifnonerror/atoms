import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(os.tmpdir(), "forma-research-db-"));
process.env.DATA_DIR = directory;
process.env.NO_LISTEN = "true";
process.env.RUN_WORKER = "false";
process.env.MODEL_NAME = "research-test-model";
process.env.MODEL_API_KEY = "research-test-key";
process.env.MODEL_BUDGET_MODE = "disabled";

const { initDb, query, closeDb, id } = await import("../src/db.js");
const { latestResearchReport, saveResearchReport } =
  await import("../src/research-store.js");
await initDb();
const { app } = await import("../src/server.js");

after(async () => {
  await app.close();
  await closeDb();
  await rm(directory, { recursive: true, force: true });
});

test("research evidence persists as a run-scoped source record", async () => {
  const sessionId = id();
  const projectId = id();
  const runId = id();
  await query("INSERT INTO sessions(id,token_hash) VALUES($1,$2)", [
    sessionId,
    id(),
  ]);
  await query(
    "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'slides','研究')",
    [projectId, sessionId],
  );
  await query(
    "INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem) VALUES($1,$2,0,'{}','running','researching',$3)",
    [runId, projectId, id()],
  );
  await saveResearchReport(projectId, runId, {
    id: id(),
    question: "研究问题",
    queries: ["query"],
    createdAt: new Date().toISOString(),
    status: "complete",
    provider: "test",
    sources: [
      {
        id: "S1",
        title: "Source",
        url: "https://example.com/source",
        domain: "example.com",
        publishedAt: null,
        fetchedAt: new Date().toISOString(),
        snippet: "Snippet",
        evidence: ["Grounded evidence"],
        contentHash: "a".repeat(64),
        fetched: true,
      },
    ],
    warnings: ["Review source date"],
    stats: {
      queries: 1,
      searchResults: 1,
      fetchedSources: 1,
      evidenceItems: 1,
    },
  });
  const report = await latestResearchReport(projectId);
  assert.equal(report.run_id, runId);
  assert.equal(report.sources[0].id, "S1");
  assert.equal(report.sources[0].evidence[0], "Grounded evidence");
  assert.deepEqual(report.warnings, ["Review source date"]);
  assert.equal(report.stats.fetchedSources, 1);
});

test("run API persists the Deep Research request exactly once", async () => {
  const session = await app.inject({
    method: "POST",
    url: "/api/session",
    payload: {},
  });
  const cookie = session.cookies
    .map((item) => `${item.name}=${item.value}`)
    .join("; ");
  const project = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { cookie },
    payload: { kind: "slides", title: "研究请求" },
  });
  const body = {
    prompt: "研究一个主题并生成页面",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: id(),
    mode: "deep_research",
    research: { enabled: true, maxSources: 4 },
  };
  const run = await app.inject({
    method: "POST",
    url: `/api/projects/${project.json().id}/runs`,
    headers: { cookie },
    payload: body,
  });
  assert.equal(run.statusCode, 200, run.body);
  assert.equal(run.json().input.mode, "deep_research");
  assert.deepEqual(run.json().input.research, body.research);
  const replay = await app.inject({
    method: "POST",
    url: `/api/projects/${project.json().id}/runs`,
    headers: { cookie },
    payload: body,
  });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().id, run.json().id);
});
