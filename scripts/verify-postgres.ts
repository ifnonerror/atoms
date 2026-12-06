/** Explicit opt-in only. Creates/drops its own random DB; never runs against existing app tables. */
import assert from "node:assert/strict";
import { fork, type Serializable } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const adminUrl = process.env.POSTGRES_VERIFY_ADMIN_URL;
if (!adminUrl)
  throw Error(
    "Set POSTGRES_VERIFY_ADMIN_URL to an explicitly authorized test PostgreSQL admin URL. A fresh random database will be created and dropped.",
  );
const admin = new pg.Client({ connectionString: adminUrl });
const name = "forma_verify_" + randomUUID().replaceAll("-", "");
const data = await mkdtemp(path.join(os.tmpdir(), "forma-real-pg-"));
const dbUrl = new URL(adminUrl);
dbUrl.pathname = "/" + name;
let db: pg.Client | undefined;
let created = false;
const children = new Set<ReturnType<typeof fork>>();
const evidence: string[] = [];
const report = (value: string) => {
  evidence.push(value);
  console.log("PASS " + value);
};
let release: (() => void) | undefined;
let observed: (() => void) | undefined;
let requests = 0;
const artifact = {
  kind: "web_app",
  schemaVersion: 1,
  title: "explicit non-AI PostgreSQL fixture",
  html: "<main><button>测试</button></main>",
  css: "body{color:#123}",
  js: "document.querySelector('button').onclick=()=>{};",
};
const provider = createServer(async (req, res) => {
  for await (const _ of req) {
    /* drain */
  }
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/v1/messages/count_tokens") {
    res.end('{"input_tokens":100}');
    return;
  }
  assert.equal(req.url, "/v1/messages");
  requests++;
  observed?.();
  await new Promise<void>((resolve) => {
    release = resolve;
  });
  res.end(
    JSON.stringify({
      content: [{ type: "text", text: JSON.stringify(artifact) }],
      stop_reason: "end_turn",
      usage: { input_tokens: 100, output_tokens: 100 },
    }),
  );
});
await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
const address = provider.address();
if (!address || typeof address === "string") throw Error("no provider port");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: "test",
  DATABASE_URL: dbUrl.href,
  DATA_DIR: data,
  MODEL_API_KEY: "non-ai-test-only",
  MODEL_NAME: "non-ai-fixture",
  MODEL_BASE_URL: "http://127.0.0.1:" + address.port,
  MODEL_INPUT_USD_PER_MTOK: "3",
  MODEL_OUTPUT_USD_PER_MTOK: "15",
  MODEL_TOTAL_BUDGET_USD: "0.30",
  MODEL_REQUEST_LIMIT_USD: "0.20",
  GLOBAL_MODEL_CONCURRENCY: "1",
  GLOBAL_OUTSTANDING_RUN_LIMIT: "8",
  DAILY_RUN_LIMIT: "100",
  VISITOR_DAILY_RUN_LIMIT: "20",
  // Explicitly keep verification bytes local, regardless of caller's production configuration.
  S3_ENDPOINT: "",
  S3_BUCKET: "",
  S3_ACCESS_KEY: "",
  S3_SECRET_KEY: "",
};
function peer(payload: Serializable, extras: NodeJS.ProcessEnv = {}) {
  const child = fork(
    fileURLToPath(new URL("./helpers/postgres-peer.ts", import.meta.url)),
    [],
    {
      env: { ...env, ...extras },
      execArgv: ["--import", "tsx"],
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  children.add(child);
  let stderr = "";
  child.stderr?.on("data", (d) => {
    stderr += d;
  });
  let readyReject!: (error: Error) => void;
  let readyResolve!: () => void,
    resultResolve!: (v: any) => void,
    reject!: (e: Error) => void;
  const ready = new Promise<void>((r, j) => {
    readyResolve = r;
    readyReject = j;
  });
  ready.catch(() => {});
  const result = new Promise<any>((r, j) => {
    resultResolve = r;
    reject = j;
  });
  // Avoid unhandled rejection while a different peer is awaited.
  result.catch(() => {});
  let received = false;
  const timer = setTimeout(() => {
    const error = Error("verification peer timed out");
    readyReject(error);
    reject(error);
    child.kill();
  }, 30000);
  child.on("message", (m: any) => {
    if (m.ready) readyResolve();
    else {
      received = true;
      resultResolve(m);
    }
  });
  child.on("error", (error) => {
    readyReject(error);
    reject(error);
  });
  child.on("exit", (code) => {
    clearTimeout(timer);
    children.delete(child);
    if (!received) {
      const error = Error("peer exit " + code + ": " + stderr.slice(-1000));
      readyReject(error);
      reject(error);
    }
  });
  return { child, ready, result, go: () => child.send(payload) };
}
async function batch(payloads: Serializable[], extras: NodeJS.ProcessEnv = {}) {
  const peers = payloads.map((p) => peer(p, extras));
  await Promise.all(peers.map((p) => p.ready));
  peers.forEach((p) => p.go());
  return Promise.all(peers.map((p) => p.result));
}
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(label + " timed out")), 30000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const q = (sql: string, args: unknown[] = []) => db!.query(sql, args);
async function project() {
  const owner = randomUUID(),
    pid = randomUUID();
  await q("INSERT INTO sessions(id,token_hash) VALUES($1,$1)", [owner]);
  await q(
    "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'web_app','verification only')",
    [pid, owner],
  );
  return { owner, pid };
}
const admission = (p: { pid: string; owner: string }, key = randomUUID()) => ({
  action: "admit",
  project: p.pid,
  owner: p.owner,
  body: {
    prompt: "显式非AI并发夹具",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: key,
  },
});
async function clearTasks() {
  await q("UPDATE projects SET active_run=NULL");
  await q(
    "UPDATE runs SET status='failed',claim=NULL WHERE status IN ('queued','running')",
  );
}
try {
  await admin.connect();
  await admin.query('CREATE DATABASE "' + name + '"');
  created = true;
  db = new pg.Client({ connectionString: dbUrl.href });
  await db.connect();
  assert.deepEqual(
    (await batch([{ action: "init" }, { action: "init" }])).map((r) => r.ok),
    [true, true],
  );
  report(
    "two independent processes safely migrate a fresh PostgreSQL database",
  );
  const p = await project();
  const raced = await batch([admission(p), admission(p)]);
  assert.equal(raced.filter((r) => r.ok).length, 1);
  assert.equal(
    (await q("SELECT count(*)::int n FROM runs WHERE project_id=$1", [p.pid]))
      .rows[0].n,
    1,
  );
  assert.equal(
    (
      await q("SELECT count(*)::int n FROM messages WHERE project_id=$1", [
        p.pid,
      ])
    ).rows[0].n,
    1,
  );
  report(
    "simultaneous distinct requests admit one project task and one user message",
  );
  await clearTasks();
  const idemProject = await project(),
    same = admission(idemProject);
  const idem = await batch([same, same]);
  assert.ok(idem.every((r) => r.ok));
  assert.equal(idem[0].value.id, idem[1].value.id);
  assert.equal(
    (
      await q("SELECT count(*)::int n FROM messages WHERE project_id=$1", [
        idemProject.pid,
      ])
    ).rows[0].n,
    1,
  );
  report(
    "concurrent idempotent replay returns one shared task without duplicate messages",
  );
  await clearTasks();
  const a = await project(),
    b = await project();
  const capped = await batch([admission(a), admission(b)], {
    GLOBAL_OUTSTANDING_RUN_LIMIT: "1",
  });
  assert.equal(capped.filter((r) => r.ok).length, 1);
  assert.equal(
    (await q("SELECT count(*)::int n FROM runs WHERE status='queued'")).rows[0]
      .n,
    1,
  );
  report(
    "global outstanding-task admission cap holds across independent processes",
  );
  await clearTasks();
  const c = await project(),
    d = await project();
  const moneyRuns = await batch([admission(c), admission(d)]);
  assert.ok(moneyRuns.every((r) => r.ok));
  const claims = moneyRuns.map((r) => ({
    id: r.value.id,
    claim: randomUUID(),
  }));
  for (const r of claims)
    await q(
      "UPDATE runs SET status='running',claim=$2,lease_until=now()+interval '40 seconds' WHERE id=$1",
      [r.id, r.claim],
    );
  const budget = await batch(claims.map((run) => ({ action: "budget", run })));
  assert.equal(budget.filter((r) => r.ok).length, 1);
  assert.equal(
    (await q("SELECT sum(reserved_micros)::text amount FROM model_budget"))
      .rows[0].amount,
    "198330",
  );
  assert.equal(
    (
      await batch([
        { action: "budget", run: claims[budget.findIndex((r) => r.ok)] },
      ])
    )[0].ok,
    false,
  );
  report(
    "shared monetary cap admits one reservation; fresh process cannot spend the same task twice",
  );
  await clearTasks();
  const work = await project();
  const otherWork = await project();
  assert.ok((await batch([admission(work)]))[0].ok);
  assert.ok((await batch([admission(otherWork)]))[0].ok);
  const workers = [
    peer({ action: "work" }, { MODEL_TOTAL_BUDGET_USD: "10" }),
    peer({ action: "work" }, { MODEL_TOTAL_BUDGET_USD: "10" }),
  ];
  const called = new Promise<void>((r) => {
    observed = r;
  });
  await Promise.all(workers.map((p) => p.ready));
  workers.forEach((p) => p.go());
  const loser = await Promise.race(workers.map((p) => p.result));
  assert.equal(loser.ok, true);
  assert.equal(loser.value, false);
  await bounded(called, "worker model dispatch");
  assert.equal(
    (
      await q(
        "SELECT count(*)::int n FROM runs WHERE status='running' AND lease_until>now()",
      )
    ).rows[0].n,
    1,
  );
  assert.equal(
    (await q("SELECT count(*)::int n FROM runs WHERE status='queued'")).rows[0]
      .n,
    1,
  );
  assert.equal(requests, 1);
  release!();
  const worked = await Promise.all(workers.map((p) => p.result));
  assert.equal(worked.filter((r) => r.value === true).length, 1);
  const done = (
    await q(
      "SELECT * FROM projects WHERE id IN ($1,$2) AND current_version IS NOT NULL",
      [work.pid, otherWork.pid],
    )
  ).rows[0];
  assert.equal(done.revision, 1);
  assert.ok(done.current_version);
  assert.equal(done.active_run, null);
  assert.equal(
    (
      await q("SELECT count(*)::int n FROM versions WHERE project_id=$1", [
        done.id,
      ])
    ).rows[0].n,
    1,
  );
  report(
    "two workers with two queued projects respect global concurrency=1 and commit one immutable version",
  );
  await clearTasks();
  const crashProject = await project();
  const admitted = (await batch([admission(crashProject)]))[0];
  assert.ok(admitted.ok);
  const crash = peer({ action: "work" }, { MODEL_TOTAL_BUDGET_USD: "10" });
  const crashCalled = new Promise<void>((r) => {
    observed = r;
  });
  await crash.ready;
  crash.go();
  await bounded(crashCalled, "crash fixture dispatch");
  const old = (await q("SELECT * FROM runs WHERE id=$1", [admitted.value.id]))
    .rows[0];
  assert.ok(old.claim);
  crash.child.kill("SIGKILL");
  await assert.rejects(crash.result, /peer exit/);
  release!();
  await q("UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=$1", [
    old.id,
  ]);
  const recovery = await batch([{ action: "recover" }, { action: "recover" }]);
  assert.ok(recovery.every((r) => r.ok));
  const interrupted = (
    await q("SELECT status,claim FROM runs WHERE id=$1", [old.id])
  ).rows[0];
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.claim, null);
  const stale = (
    await batch([
      {
        action: "commit",
        run: old,
        project: { id: crashProject.pid },
        candidate: {
          vid: randomUUID(),
          key: "versions/never-written.json",
          serialized: JSON.stringify(artifact),
          checks: [],
          artifact,
        },
      },
    ])
  )[0];
  assert.equal(stale.ok, false);
  assert.match(stale.error, /执行权/);
  assert.equal(
    (
      await q("SELECT count(*)::int n FROM versions WHERE project_id=$1", [
        crashProject.pid,
      ])
    ).rows[0].n,
    0,
  );
  assert.equal(
    (await q("SELECT active_run FROM projects WHERE id=$1", [crashProject.pid]))
      .rows[0].active_run,
    null,
  );
  assert.equal(
    (
      await q("SELECT count(*)::int n FROM model_budget WHERE run_id=$1", [
        old.id,
      ])
    ).rows[0].n,
    1,
  );
  assert.equal(
    (
      await q(
        "SELECT count(*)::int n FROM events WHERE run_id=$1 AND type='interrupted'",
        [old.id],
      )
    ).rows[0].n,
    1,
  );
  assert.equal(requests, 2);
  report(
    "killed worker recovers once, retains uncertain spend, rejects stale commit and never auto-replays model",
  );
  console.log(
    JSON.stringify(
      {
        passed: evidence.length,
        liveModel: false,
        storage: "local filesystem",
        database: "real PostgreSQL",
        checks: evidence,
      },
      null,
      2,
    ),
  );
} finally {
  release?.();
  for (const child of children) child.kill("SIGKILL");
  provider.closeAllConnections();
  await new Promise<void>((r) => provider.close(() => r()));
  await db?.end();
  if (created) {
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",
      [name],
    );
    await admin.query('DROP DATABASE "' + name + '"');
  }
  await admin.end();
  await rm(data, { recursive: true, force: true });
}
