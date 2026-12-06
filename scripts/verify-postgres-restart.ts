/** Opt-in: creates and destroys only its own PostgreSQL container/volume and temp app data. */
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
const name = "forma-pg-restart-" + randomUUID().slice(0, 8);
const data = await mkdtemp(path.join(os.tmpdir(), "forma-pg-restart-"));
const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 60000 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
let made = false,
  app: ChildProcess | undefined,
  logs = "";
const port = await freePort(),
  preview = await freePort(),
  origin = "http://127.0.0.1:" + port;
const digest = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
try {
  const requestedDbPort = await freePort();
  docker(
    "run",
    "--detach",
    "--name",
    name,
    "--publish",
    `127.0.0.1:${requestedDbPort}:5432`,
    "--env",
    "POSTGRES_USER=forma_test",
    "--env",
    "POSTGRES_PASSWORD=local_test_only",
    "--env",
    "POSTGRES_DB=forma_test",
    process.env.POSTGRES_VERIFY_IMAGE ||
      "public.ecr.aws/docker/library/postgres:17-alpine",
  );
  made = true;
  const info = JSON.parse(docker("inspect", name))[0],
    id = info.Id;
  const dbPort = info.NetworkSettings.Ports["5432/tcp"][0].HostPort;
  const url = `postgresql://forma_test:local_test_only@127.0.0.1:${dbPort}/forma_test`;
  async function dbReady() {
    let last = "";
    for (let i = 0; i < 100; i++) {
      const c = new pg.Client({
        connectionString: url,
        connectionTimeoutMillis: 500,
      });
      try {
        await c.connect();
        await c.query("SELECT 1");
        return;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
        await sleep(100);
      } finally {
        await c.end().catch(() => {});
      }
    }
    throw Error(
      "test DB startup timeout: " + last + "\n" + docker("logs", name),
    );
  }
  await dbReady();
  app = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      NODE_ENV: "test",
      DATABASE_URL: url,
      DATA_DIR: data,
      PORT: String(port),
      PREVIEW_PORT: String(preview),
      RUN_WORKER: "true",
      NO_LISTEN: "false",
    },
  });
  app.stdout!.on("data", (b) => (logs += b));
  app.stderr!.on("data", (b) => (logs += b));
  for (let i = 0; ; i++) {
    assert.equal(app.exitCode, null, logs);
    try {
      if ((await fetch(origin + "/health")).ok) break;
    } catch {}
    if (i > 100) throw Error("app startup timeout " + logs);
    await sleep(100);
  }
  const session = await fetch(origin + "/api/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie")!.split(";")[0];
  const headers = { cookie, "content-type": "application/json" };
  const created = await fetch(origin + "/api/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      kind: "slides",
      title: "Explicit non-AI PostgreSQL restart fixture",
    }),
  });
  assert.equal(created.status, 200);
  const pid = ((await created.json()) as any).id;
  const vid = randomUUID(),
    artifact = {
      kind: "slides",
      schemaVersion: 1,
      title: "Database restart fixture",
      theme: {
        name: "Deep green",
        background: "#122015",
        foreground: "#FFFFFF",
        accent: "#CAEEA2",
      },
      slides: [
        {
          id: "s1",
          layout: "cover",
          title: "保存版本",
          body: ["非AI测试"],
          secondary: [],
        },
      ],
    };
  const key = `versions/${pid}/${vid}.json`,
    bytes = JSON.stringify(artifact);
  await mkdir(path.join(data, "objects", "versions", pid), { recursive: true });
  await writeFile(path.join(data, "objects", key), bytes);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,'[]',$5)",
    [vid, pid, key, digest(bytes), "non-AI fixture"],
  );
  await client.query(
    "UPDATE projects SET current_version=$2,revision=1 WHERE id=$1",
    [pid, vid],
  );
  await client.end();
  assert.equal(
    (
      await fetch(origin + `/api/projects/${pid}/data/todos`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          value: [{ title: "persist across database restart", done: true }],
        }),
      })
    ).status,
    200,
  );
  const queued = await fetch(origin + `/api/versions/${vid}/exports`, {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(queued.status, 200);
  const eid = ((await queued.json()) as any).id;
  for (let i = 0; ; i++) {
    const r = await fetch(origin + "/api/exports/" + eid, {
      headers: { cookie },
    });
    const job = (await r.json()) as any;
    if (job.status === "succeeded") break;
    if (job.status === "failed" || i > 100)
      throw Error("export failed " + JSON.stringify(job));
    await sleep(100);
  }
  const before = await fetch(origin + `/api/projects/${pid}`, {
    headers: { cookie },
  });
  assert.equal(before.status, 200);
  const snapshot = (await before.json()) as any;
  const download = await fetch(origin + `/api/exports/${eid}/download`, {
    headers: { cookie },
  });
  assert.equal(download.status, 200);
  const exportHash = digest(Buffer.from(await download.arrayBuffer()));
  console.log(
    "PASS real PostgreSQL persisted project, immutable version, project data and completed PPTX export",
  );
  assert.equal(JSON.parse(docker("inspect", name))[0].Id, id);
  docker("stop", "--time", "3", name);
  await sleep(400);
  assert.equal(
    app.exitCode,
    null,
    "API process crashed on idle PostgreSQL disconnect: " + logs,
  );
  const unavailable = await fetch(origin + `/api/projects/${pid}`, {
    headers: { cookie },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(unavailable.status, 500);
  docker("start", name);
  await dbReady();
  assert.equal(
    app.exitCode,
    null,
    "API process did not survive database restart: " + logs,
  );
  const after = await fetch(origin + `/api/projects/${pid}`, {
    headers: { cookie },
  });
  assert.equal(after.status, 200);
  const restored = (await after.json()) as any;
  assert.equal(restored.id, pid);
  assert.equal(restored.revision, 1);
  assert.equal(restored.current_version, vid);
  assert.deepEqual(restored.artifact, snapshot.artifact);
  assert.equal(restored.exportJob.id, eid);
  assert.equal(restored.exportJob.status, "succeeded");
  const business = await fetch(origin + `/api/projects/${pid}/data/todos`, {
    headers: { cookie },
  });
  assert.equal(business.status, 200);
  assert.match(await business.text(), /persist across database restart/);
  const reDownload = await fetch(origin + `/api/exports/${eid}/download`, {
    headers: { cookie },
  });
  assert.equal(reDownload.status, 200);
  assert.equal(digest(Buffer.from(await reDownload.arrayBuffer())), exportHash);
  console.log(
    "PASS same API process survives actual database service outage and reconnects; version/data/pinned PPTX bytes unchanged",
  );
  console.log(
    "Object store is local filesystem and artifact is non-AI. This does not prove S3, live model or public deployment.",
  );
} finally {
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = once(app, "exit");
    app.kill();
    await exited;
  }
  if (made) docker("rm", "--force", "--volumes", name);
  const resolved = path.resolve(data);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith("forma-pg-restart-"));
  await rm(resolved, {
    recursive: true,
    force: true,
    maxRetries: 4,
    retryDelay: 200,
  });
}
