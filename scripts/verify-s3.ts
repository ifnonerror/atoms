/** Opt-in local SeaweedFS acceptance. Binary must be explicitly selected and trusted. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import pg from "pg";
import {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";
const binary = process.env.SEAWEED_VERIFY_BIN;
if (!binary || !path.isAbsolute(binary))
  throw Error(
    "Set SEAWEED_VERIFY_BIN to a trusted absolute SeaweedFS executable path. No binary is downloaded automatically.",
  );
const root = await mkdtemp(path.join(os.tmpdir(), "forma-real-s3-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
const ports = await Promise.all(Array.from({ length: 9 }, freePort));
assert.equal(new Set(ports).size, ports.length);
const [master, masterGrpc, volume, volumeGrpc, filer, filerGrpc, s3, s3Grpc] =
  ports;
const bucket = "forma-test-" + randomUUID().slice(0, 8),
  access = "test-" + randomUUID(),
  secret = randomUUID() + randomUUID();
const endpoint = "http://127.0.0.1:" + s3;
const credentials = { accessKeyId: access, secretAccessKey: secret };
const client = new S3Client({
  endpoint,
  region: "us-east-1",
  forcePathStyle: true,
  credentials,
  maxAttempts: 1,
});
let service: ChildProcess | undefined,
  app: ChildProcess | undefined,
  logs = "",
  appLogs = "";
let closeDb: (() => Promise<void>) | undefined;
const adminUrl = process.env.S3_VERIFY_POSTGRES_ADMIN_URL;
const databaseName = "forma_s3_verify_" + randomUUID().replaceAll("-", "");
let admin: pg.Client | undefined,
  databaseCreated = false,
  databaseUrl = "";
async function stop(child: ChildProcess | undefined) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
}
const config = path.join(root, "s3.json");
await writeFile(
  config,
  JSON.stringify({
    identities: [
      {
        name: "local-test-only",
        credentials: [{ accessKey: access, secretKey: secret }],
        actions: ["Admin", "Read", "Write", "List", "Tagging"],
      },
    ],
  }),
);
const storeDir = path.join(root, "store");
await mkdir(storeDir);
async function start() {
  service = spawn(
    binary!,
    [
      "mini",
      "-dir=" + storeDir,
      "-ip=127.0.0.1",
      "-ip.bind=127.0.0.1",
      "-master.port=" + master,
      "-master.port.grpc=" + masterGrpc,
      "-volume.port=" + volume,
      "-volume.port.grpc=" + volumeGrpc,
      "-filer.port=" + filer,
      "-filer.port.grpc=" + filerGrpc,
      "-s3.port=" + s3,
      "-s3.port.grpc=" + s3Grpc,
      "-s3.config=" + config,
      "-s3.iam=false",
      "-s3.port.iceberg=0",
      "-s3.port.lance=0",
      "-admin.ui=false",
      "-webdav=false",
      "-master.telemetry=false",
      "-master.volumeSizeLimitMB=64",
      "-volume.max=2",
    ],
    {
      cwd: storeDir,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        HOME: root,
      },
    },
  );
  service.stdout!.on("data", (b) => (logs += b));
  service.stderr!.on("data", (b) => (logs += b));
  for (let i = 0; i < 200; i++) {
    assert.equal(service.exitCode, null, logs);
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
      return;
    } catch (e) {
      if ((e as any).$metadata?.httpStatusCode === 404) return;
    }
    await sleep(100);
  }
  throw Error("S3 startup timeout " + logs.slice(-8000));
}
let provider: ReturnType<typeof createServer> | undefined;
try {
  if (adminUrl) {
    admin = new pg.Client({
      connectionString: adminUrl,
      connectionTimeoutMillis: 3000,
    });
    await admin.connect();
    await admin.query('CREATE DATABASE "' + databaseName + '"');
    databaseCreated = true;
    const url = new URL(adminUrl);
    url.pathname = "/" + databaseName;
    databaseUrl = url.href;
  }
  await start();
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL = "";
  process.env.DATA_DIR = path.join(root, "adapter");
  Object.assign(process.env, {
    S3_ENDPOINT: endpoint,
    S3_BUCKET: bucket,
    S3_ACCESS_KEY: access,
    S3_SECRET_KEY: secret,
    S3_REGION: "us-east-1",
    S3_CREATE_BUCKET: "false",
  });
  const store = await import("../src/store.js");
  closeDb = (await import("../src/db.js")).closeDb;
  await store.initStore();
  const fixture = Buffer.from("real S3 adapter round-trip 数据");
  await store.put("verification/bytes.bin", fixture);
  assert.deepEqual(await store.get("verification/bytes.bin"), fixture);
  // Exercise the application's actual 500-key pagination, not a hand-written substitute.
  const keys = Array.from(
    { length: 501 },
    (_, i) => `verification/page-${String(i).padStart(4, "0")}.txt`,
  );
  for (let i = 0; i < keys.length; i += 16)
    await Promise.all(
      keys.slice(i, i + 16).map((k) => store.put(k, k, "text/plain")),
    );
  const listed = [];
  for await (const item of store.listObjects()) listed.push(item);
  assert.equal(listed.length, 502);
  assert.ok(listed.every((x) => Number.isFinite(x.modifiedAt.getTime())));
  await store.deleteObject(keys[0]);
  await assert.rejects(() => store.get(keys[0]));
  const wrong = new S3Client({
    endpoint,
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: "wrong", secretAccessKey: "wrong" },
    maxAttempts: 1,
  });
  await assert.rejects(() =>
    wrong.send(new HeadBucketCommand({ Bucket: bucket })),
  );
  wrong.destroy();
  assert.notEqual(
    (await fetch(`${endpoint}/${bucket}/verification/bytes.bin`)).status,
    200,
  );
  console.log(
    "PASS real S3 adapter put/get/list over500 objects/delete; wrong and anonymous credentials denied",
  );
  const artifact = {
    kind: "slides",
    schemaVersion: 1,
    title: "真实存储验收",
    theme: {
      name: "深绿",
      background: "#122015",
      foreground: "#FFFFFF",
      accent: "#CAEEA2",
    },
    slides: [
      {
        id: "s1",
        layout: "cover",
        title: "可靠保存",
        body: ["非AI测试数据"],
        secondary: [],
      },
    ],
  };
  provider = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    res.setHeader("content-type", "application/json");
    res.end(
      req.url?.endsWith("/count_tokens")
        ? JSON.stringify({ input_tokens: 100 })
        : JSON.stringify({
            content: [{ type: "text", text: JSON.stringify(artifact) }],
            stop_reason: "end_turn",
            usage: { input_tokens: 100, output_tokens: 100 },
          }),
    );
  });
  await new Promise<void>((r) => provider!.listen(0, "127.0.0.1", r));
  const providerPort = (provider.address() as { port: number }).port;
  const appPort = await freePort(),
    previewPort = await freePort(),
    origin = "http://127.0.0.1:" + appPort;
  app = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      NODE_ENV: "test",
      DATA_DIR: path.join(root, "app"),
      DATABASE_URL: databaseUrl,
      S3_ENDPOINT: endpoint,
      S3_BUCKET: bucket,
      S3_ACCESS_KEY: access,
      S3_SECRET_KEY: secret,
      S3_REGION: "us-east-1",
      PORT: String(appPort),
      PREVIEW_PORT: String(previewPort),
      RUN_WORKER: "true",
      MODEL_API_KEY: "explicit-non-ai-stub",
      MODEL_NAME: "non-ai-fixture",
      MODEL_BASE_URL: "http://127.0.0.1:" + providerPort,
      MODEL_INPUT_USD_PER_MTOK: "3",
      MODEL_OUTPUT_USD_PER_MTOK: "15",
      MODEL_TOTAL_BUDGET_USD: "1",
      MODEL_REQUEST_LIMIT_USD: "0.50",
    },
  });
  app.stdout!.on("data", (b) => (appLogs += b));
  app.stderr!.on("data", (b) => (appLogs += b));
  for (let i = 0; ; i++) {
    assert.equal(app.exitCode, null, appLogs);
    try {
      if ((await fetch(origin + "/health")).ok) break;
    } catch {}
    if (i > 100) throw Error("app start timeout " + appLogs);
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
      title: "Explicit non-AI S3 acceptance",
    }),
  });
  assert.equal(created.status, 200);
  const pid = ((await created.json()) as any).id;
  const png = await sharp({
    create: { width: 16, height: 8, channels: 3, background: "#eeddcc" },
  })
    .png()
    .toBuffer();
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(png)], { type: "image/png" }),
    "source.png",
  );
  const uploaded = await fetch(origin + `/api/projects/${pid}/attachments`, {
    method: "POST",
    headers: { cookie },
    body: form,
  });
  assert.equal(uploaded.status, 200);
  const aid = ((await uploaded.json()) as any).id;
  async function wait(url: string, terminal: string[]) {
    for (let i = 0; i < 150; i++) {
      const r = await fetch(origin + url, { headers: { cookie } });
      assert.equal(r.status, 200);
      const value = (await r.json()) as any;
      if (terminal.includes(value.status)) return value;
      await sleep(100);
    }
    throw Error("poll timeout " + url);
  }
  assert.equal(
    (await wait("/api/attachments/" + aid, ["ready", "failed"])).status,
    "ready",
  );
  const admitted = await fetch(origin + `/api/projects/${pid}/runs`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      prompt: "explicit non-AI storage acceptance",
      attachments: [aid],
      baseRevision: 0,
      idempotencyKey: randomUUID(),
    }),
  });
  assert.equal(admitted.status, 200, await admitted.clone().text());
  const rid = ((await admitted.json()) as any).id;
  const run = await wait("/api/runs/" + rid, ["succeeded", "failed"]);
  assert.equal(run.status, "succeeded", JSON.stringify(run));
  const vid = run.result_version;
  assert.ok(vid);
  const queued = await fetch(origin + `/api/versions/${vid}/exports`, {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(queued.status, 200);
  const eid = ((await queued.json()) as any).id;
  assert.equal(
    (await wait("/api/exports/" + eid, ["succeeded", "failed"])).status,
    "succeeded",
  );
  const dl = await fetch(origin + `/api/exports/${eid}/download`, {
    headers: { cookie },
  });
  assert.equal(dl.status, 200);
  const bytes = Buffer.from(await dl.arrayBuffer()),
    hash = createHash("sha256").update(bytes).digest("hex");
  assert.equal(bytes.subarray(0, 2).toString(), "PK");
  assert.deepEqual(
    Buffer.from(
      await (
        await fetch(origin + `/api/attachments/${aid}/content`, {
          headers: { cookie },
        })
      ).arrayBuffer(),
    ),
    png,
  );
  console.log(
    "PASS actual app/worker stores uploaded image, parsed metadata, immutable generated version and pinned editable PPTX on real S3 (provider is non-AI stub)",
  );
  await stop(service);
  await start();
  assert.deepEqual(await store.get("verification/bytes.bin"), fixture);
  const reopened = await fetch(origin + `/api/projects/${pid}`, {
    headers: { cookie },
  });
  assert.equal(reopened.status, 200);
  assert.equal(((await reopened.json()) as any).current_version, vid);
  const redl = await fetch(origin + `/api/exports/${eid}/download`, {
    headers: { cookie },
  });
  assert.equal(redl.status, 200);
  assert.equal(
    createHash("sha256")
      .update(Buffer.from(await redl.arrayBuffer()))
      .digest("hex"),
    hash,
  );
  console.log(
    "PASS real S3 service restart preserves object bytes, project version and identical exported PPTX; same app process remains live",
  );
  console.log(
    "This is local SeaweedFS S3 with " +
      (databaseUrl ? "real PostgreSQL" : "PGlite") +
      " and a non-AI provider fixture; not cloud S3, live AI or public deployment.",
  );
} finally {
  await stop(app);
  await stop(service);
  client.destroy();
  await closeDb?.();
  if (admin && databaseCreated) {
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",
      [databaseName],
    );
    await admin.query('DROP DATABASE "' + databaseName + '"');
  }
  await admin?.end();
  if (provider) {
    provider.closeAllConnections();
    await new Promise<void>((r) => provider!.close(() => r()));
  }
  const resolved = path.resolve(root);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith("forma-real-s3-"));
  await rm(resolved, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 300,
  });
}
