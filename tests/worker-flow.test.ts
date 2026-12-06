import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import JSZip from "jszip";
import { PPTX_EXPORTER } from "../src/export-config.js";
process.env.MODEL_MAX_OUTPUT_TOKENS = "12000";
process.env.DATA_DIR = await mkdtemp(
  path.join(os.tmpdir(), "forma-worker-flow-"),
);
Object.assign(process.env, {
  MODEL_BUDGET_MODE: "disabled",
  MODEL_MAX_CALLS: "20",
  FORMA_WEB_WORKSPACE: "disabled",
  FORMA_PPT_WORKSPACE: "disabled",
  MODEL_API_KEY: "test-only-no-real-credentials",
  MODEL_NAME: "deterministic-test-model",
  MODEL_TOTAL_BUDGET_USD: "10",
  MODEL_REQUEST_LIMIT_USD: "1",
  MODEL_INPUT_USD_PER_MTOK: "3",
  MODEL_OUTPUT_USD_PER_MTOK: "15",
});
let nextArtifact: any,
  fail = false;
const requests: any[] = [];
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/v1/messages/count_tokens") {
    res.end(JSON.stringify({ input_tokens: 100 }));
    return;
  }
  assert.equal(req.url, "/v1/messages");
  requests.push(JSON.parse(body));
  if (fail) {
    res.statusCode = 503;
    res.end('{"error":"test-only failure"}');
    return;
  }
  const request = requests.at(-1);
  assert.equal(request.stream, true);
  assert.deepEqual(
    request.tools.map((t: any) => t.name),
    ["submit_artifact"],
  );
  const events = [
    {
      type: "message_start",
      message: {
        id: "fixture",
        role: "assistant",
        content: [],
        model: request.model,
        usage: { input_tokens: 100, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "tool_use",
        id: "call" + requests.length,
        name: "submit_artifact",
        input: {},
      },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify({ json: JSON.stringify(nextArtifact) }),
      },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 100 },
    },
    { type: "message_stop" },
  ];
  res.setHeader("Content-Type", "text/event-stream");
  res.end(
    events
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join(""),
  );
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
const addr = provider.address();
if (!addr || typeof addr === "string") throw Error("no port");
process.env.MODEL_BASE_URL = "http://127.0.0.1:" + addr.port;
const { initDb, closeDb, query, id, hash } = await import("../src/db.js");
const { get, put } = await import("../src/store.js");
const { createRun, processRun, processExport } = await import("../src/jobs.js");
await initDb();
after(async () => {
  await new Promise<void>((resolve, reject) =>
    provider.close((e) => (e ? reject(e) : resolve())),
  );
  await closeDb();
  await rm(process.env.DATA_DIR!, { recursive: true, force: true });
});
async function project(kind: string) {
  const owner = id(),
    pid = id();
  await query("INSERT INTO sessions(id,token_hash) VALUES($1,$1)", [owner]);
  await query(
    "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,$3,'explicit non-AI worker fixture')",
    [pid, owner, kind],
  );
  return { pid, owner };
}
async function submit(
  p: { pid: string; owner: string },
  prompt: string,
  extras: any = {},
) {
  const row = (
    await query("SELECT revision FROM projects WHERE id=$1", [p.pid])
  ).rows[0];
  const run = await createRun(p.pid, p.owner, {
    prompt,
    attachments: [],
    baseRevision: row.revision,
    idempotencyKey: id(),
    ...extras,
  });
  assert.equal(await processRun(), true);
  return (await query("SELECT * FROM runs WHERE id=$1", [run.id])).rows[0];
}
async function artifact(vid: string) {
  const v = (await query("SELECT * FROM versions WHERE id=$1", [vid])).rows[0];
  return { row: v, data: JSON.parse((await get(v.object_key)).toString()) };
}
const web = {
  kind: "web_app",
  schemaVersion: 1,
  title: "非AI链路夹具",
  html: '<main><h1>任务清单</h1><button id="add">添加</button></main>',
  css: "body{color:#123}",
  js: 'document.querySelector("#add").addEventListener("click",()=>{});',
};
test("actual worker commits initial output and two edits; provider/validation failures preserve last immutable version", async () => {
  const p = await project("web_app");
  nextArtifact = web;
  const first = await submit(p, "生成任务清单");
  assert.equal(first.status, "succeeded", first.error);
  const events = (
    await query("SELECT type FROM events WHERE run_id=$1 ORDER BY seq", [
      first.id,
    ])
  ).rows.map((e) => e.type);
  assert.deepEqual(events, [
    "queued",
    "preparing",
    "generating",
    "validating",
    "succeeded",
  ]);
  let previous = first.result_version;
  for (const [i, prompt] of ["改成深色", "添加筛选"].entries()) {
    nextArtifact = { ...web, title: "修改" + (i + 1), css: "body{color:#456}" };
    const run = await submit(p, prompt);
    assert.equal(run.status, "succeeded");
    const context = JSON.parse(
      requests
        .at(-1)
        .messages[0].content.find(
          (b: any) => b.type === "text" && b.text.trim().startsWith("{"),
        ).text,
    );
    assert.equal(context.request, prompt);
    assert.equal(
      context.currentArtifact.title,
      (await artifact(previous)).data.title,
    );
    const saved = await artifact(run.result_version);
    assert.equal(saved.row.parent_id, previous);
    assert.ok(
      saved.row.checks.every((c: any) => c.versionId === run.result_version),
    );
    previous = run.result_version;
  }
  const before = requests.length;
  fail = true;
  const failed = await submit(p, "故障模拟");
  fail = false;
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /DSH/);
  assert.equal(requests.length, before + 1);
  nextArtifact = { ...web, js: "const = 1" };
  const invalid = await submit(p, "无效代码夹具");
  assert.equal(invalid.status, "failed");
  const state = (await query("SELECT * FROM projects WHERE id=$1", [p.pid]))
    .rows[0];
  assert.equal(state.current_version, previous);
  assert.equal(state.revision, 3);
  assert.equal(state.active_run, null);
  assert.equal(
    (
      await query("SELECT count(*)::int n FROM versions WHERE project_id=$1", [
        p.pid,
      ])
    ).rows[0].n,
    3,
  );
  assert.equal(
    (
      await query(
        "SELECT count(DISTINCT b.run_id)::int n FROM agent_model_calls b JOIN runs r ON r.id=b.run_id WHERE r.project_id=$1",
        [p.pid],
      )
    ).rows[0].n,
    5,
  );
});
test("actual slides worker includes chosen attachment, applies persisted theme and exports the edited pinned version", async () => {
  const p = await project("slides"),
    aid = id(),
    source = "attachments/" + p.pid + "/" + aid;
  await put(source, "收入42万元");
  await query(
    "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status,normalized) VALUES($1,$2,'参考.md','text/plain',15,$3,$4,'ready',$5)",
    [
      aid,
      p.pid,
      hash("收入42万元"),
      source,
      JSON.stringify({
        kind: "text",
        mode: "extracted",
        text: "收入42万元",
        warnings: [],
        contentHash: hash("收入42万元"),
      }),
    ],
  );
  const deck = {
    kind: "slides",
    schemaVersion: 1,
    title: "非AI导出夹具",
    theme: {
      name: "原始",
      background: "#FFFFFF",
      foreground: "#111111",
      accent: "#337733",
    },
    slides: [
      {
        id: "stable-slide",
        layout: "cover",
        title: "收入42万元",
        body: ["业务回顾"],
        secondary: [],
      },
    ],
  };
  nextArtifact = deck;
  const first = await submit(p, "根据附件生成汇报", {
    attachments: [aid],
    themeId: "paper",
  });
  const slideCalls = (
    await query(
      "SELECT ordinal,input_tokens,reserved_micros::text FROM agent_model_calls WHERE run_id=$1 ORDER BY ordinal",
      [first.id],
    )
  ).rows;
  assert.equal(
    first.status,
    "succeeded",
    `${first.error}; providerRequests=${requests.length}; calls=${JSON.stringify(slideCalls)}`,
  );
  assert.match(JSON.stringify(requests.at(-1).messages), /收入42万元/);
  nextArtifact = {
    ...deck,
    slides: [{ ...deck.slides[0], title: "收入增长42万元" }],
  };
  const edited = await submit(p, "只修改第一页标题", { themeId: "midnight" });
  assert.equal(edited.status, "succeeded");
  const saved = await artifact(edited.result_version);
  assert.equal(saved.data.slides[0].id, "stable-slide");
  assert.equal(saved.data.theme.name, "午夜蓝");
  const eid = id();
  await query(
    "INSERT INTO exports(id,project_id,version_id,exporter,status) VALUES($1,$2,$3,$4,'queued')",
    [eid, p.pid, edited.result_version, PPTX_EXPORTER],
  );
  assert.equal(await processExport(), true);
  const exp = (await query("SELECT * FROM exports WHERE id=$1", [eid])).rows[0];
  assert.equal(exp.status, "succeeded");
  assert.match(exp.warnings.join(" "), /字体/);
  assert.equal(exp.version_id, edited.result_version);
  const zip = await JSZip.loadAsync(await get(exp.object_key));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  assert.match(xml, /收入增长42万元/);
  assert.match(xml, /111D32/);
  assert.equal(
    (await artifact(first.result_version)).data.slides[0].title,
    "收入42万元",
  );
});
