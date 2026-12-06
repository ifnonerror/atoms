import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import os from "node:os";

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) =>
    server.close((e) => (e ? reject(e) : resolve())),
  );
  return port;
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "real server starts both listeners and local project survives process restart",
  { timeout: 60000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forma-start-smoke-"));
    const port = await freePort(),
      previewPort = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    let child: ChildProcess | undefined;
    let logs = "";
    const stop = async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null)
        return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    };
    const start = async () => {
      logs = "";
      child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
        cwd: process.cwd(),
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          NODE_ENV: "test",
          NO_LISTEN: "false",
          RUN_WORKER: "false",
          DATABASE_URL: "",
          S3_ENDPOINT: "",
          DATA_DIR: root,
          PORT: String(port),
          PREVIEW_PORT: String(previewPort),
          APP_ORIGIN: "",
        },
      });
      child.stdout!.on("data", (data) => {
        logs += data.toString();
      });
      child.stderr!.on("data", (data) => {
        logs += data.toString();
      });
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null)
          assert.fail(`server exited before health: ${logs}`);
        try {
          const health = await fetch(origin + "/health", {
            signal: AbortSignal.timeout(500),
          });
          if (health.ok) return;
        } catch {
          /* listener is not ready yet */
        }
        await sleep(100);
      }
      assert.fail(`server did not become healthy: ${logs}`);
    };
    try {
      await start();
      const preview = await fetch(`http://127.0.0.1:${previewPort}/shell`);
      assert.equal(preview.status, 200);
      assert.match(
        preview.headers.get("content-security-policy")!,
        /connect-src 'none'/,
      );
      assert.match(
        preview.headers.get("content-security-policy")!,
        new RegExp(
          `frame-ancestors http://localhost:${port} http://127\\.0\\.0\\.1:${port}`,
        ),
      );
      const session = await fetch(origin + "/api/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(session.status, 200);
      const cookie = session.headers.get("set-cookie")!.split(";")[0];
      const created = await fetch(origin + "/api/projects", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "web_app",
          title: "non-AI restart smoke",
        }),
      });
      assert.equal(created.status, 200);
      const project = (await created.json()) as { id: string };
      await stop();
      await start();
      const reopened = await fetch(origin + "/api/projects/" + project.id, {
        headers: { cookie },
      });
      assert.equal(reopened.status, 200);
      assert.equal(((await reopened.json()) as { id: string }).id, project.id);
    } finally {
      await stop();
      // Only remove the exact temp workspace allocated above, never a computed parent.
      const resolved = path.resolve(root),
        parent = path.resolve(os.tmpdir());
      assert.equal(path.dirname(resolved), parent);
      assert.ok(path.basename(resolved).startsWith("forma-start-smoke-"));
      await rm(resolved, {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 200,
      });
    }
  },
);
