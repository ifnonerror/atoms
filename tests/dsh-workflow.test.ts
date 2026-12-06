import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "forma-dsh-flow-"));
process.env.DATABASE_URL = "";
Object.assign(process.env, {
  MODEL_API_KEY: "fixture-only",
  MODEL_NAME: "deepseek-flash",
  MODEL_BUDGET_MODE: "disabled",
  FORMA_WEB_WORKSPACE: "disabled",
  FORMA_PPT_WORKSPACE: "disabled",
});
const { initDb, closeDb, query, id } = await import("../src/db.js");
const { dshWorkflow } = await import("../src/dsh/workflow.js");
const { webAppHandler } = await import("../src/handlers.js");
await initDb();
after(async () => {
  await closeDb();
  const dir = path.resolve(process.env.DATA_DIR!);
  assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith("forma-dsh-flow-"));
  await rm(dir, { recursive: true, force: true });
});
const artifact = {
  kind: "web_app",
  schemaVersion: 1,
  title: "DSH integration",
  html: "<main>Hello</main>",
  css: "",
  js: "",
};
async function run() {
  const owner = id(),
    pid = id(),
    rid = id(),
    claim = id();
  await query("INSERT INTO sessions(id,token_hash) VALUES($1,$1)", [owner]);
  await query(
    "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'web_app','fixture')",
    [pid, owner],
  );
  await query(
    "INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem,claim,lease_until) VALUES($1,$2,0,'{}','running','generating',$1,$3,now()+interval '2 minutes')",
    [rid, pid, claim],
  );
  return { pid, id: rid, claim };
}
test(
  "DSH workflow brokers paid dispatches, validates a corrected tool submission and retains ledger",
  { timeout: 60000 },
  async () => {
    const r = await run();
    let calls = 0;
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      assert.equal(req.headers["x-api-key"], "fixture-only");
      const b = JSON.parse(body);
      assert.equal(b.model, "deepseek-flash");
      calls++;
      const candidate = {
        ...artifact,
        js:
          calls === 1
            ? "const =;"
            : "document.querySelector('main').textContent='Corrected';",
      };
      const events = [
        {
          type: "message_start",
          message: { usage: { input_tokens: 100, output_tokens: 0 } },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "c" + calls,
            name: "submit_artifact",
            input: {},
          },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify({ json: JSON.stringify(candidate) }),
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
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        events
          .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
          .join(""),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    process.env.MODEL_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const stages: string[] = [];
    try {
      const result = await dshWorkflow.execute({
        handler: webAppHandler,
        project: { id: r.pid, kind: "web_app" },
        input: { prompt: "Make an app", attachments: [] },
        base: null,
        signal: new AbortController().signal,
        run: r,
        transition: async (s, m) => {
          stages.push(s + ":" + m);
        },
      });
      assert.equal(calls, 2);
      assert.equal(result.artifact.kind, "web_app");
      assert.match(JSON.stringify(result.artifact), /Corrected/);
      assert.deepEqual(
        (
          await query(
            "SELECT ordinal,reserved_micros::text cost FROM agent_model_calls WHERE run_id=$1 ORDER BY ordinal",
            [r.id],
          )
        ).rows.map((x) => [x.ordinal, x.cost]),
        [
          [1, "0"],
          [2, "0"],
        ],
      );
      assert.match(stages[0], /第 1 次/);
      assert.match(stages[1], /第 2 次/);
      assert.deepEqual(
        await readdir(path.join(process.env.DATA_DIR!, "dsh-runs")),
        [],
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test(
  "DSH adapter rejects truncated/plain-text completion and never replays provider failures",
  { timeout: 60000 },
  async () => {
    for (const mode of ["max_tokens", "end_turn", "upstream_error"]) {
      const r = await run();
      let calls = 0;
      const provider = createServer(async (req, res) => {
        for await (const _ of req) {
        }
        calls++;
        if (mode === "upstream_error") {
          res.writeHead(429);
          res.end("failure");
          return;
        }
        const events = [
          {
            type: "message_start",
            message: {
              id: "fixture",
              role: "assistant",
              content: [],
              model: "deepseek-flash",
              usage: { input_tokens: 100, output_tokens: 0 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "text_delta",
              text: "I finished (no artifact submitted)",
            },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: mode },
            usage: { output_tokens: 100 },
          },
          { type: "message_stop" },
        ];
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          events
            .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
            .join(""),
        );
      });
      await new Promise<void>((resolve) =>
        provider.listen(0, "127.0.0.1", resolve),
      );
      process.env.MODEL_BASE_URL = `http://127.0.0.1:${(provider.address() as any).port}`;
      try {
        await assert.rejects(
          dshWorkflow.execute({
            handler: webAppHandler,
            project: { id: r.pid, kind: "web_app" },
            input: { prompt: "Create app", attachments: [] },
            base: null,
            signal: new AbortController().signal,
            run: r,
            transition: async () => {},
          }),
          mode === "max_tokens"
            ? /截断|输出容量/
            : mode === "upstream_error"
              ? /429|额度|频繁/
              : /DSH/,
        );
        assert.equal(calls, 1);
        assert.deepEqual(
          await readdir(path.join(process.env.DATA_DIR!, "dsh-runs")),
          [],
        );
        assert.equal(
          (
            await query(
              "SELECT count(*)::int n FROM agent_model_calls WHERE run_id=$1",
              [r.id],
            )
          ).rows[0].n,
          1,
        );
      } finally {
        provider.closeAllConnections();
        await new Promise<void>((resolve) => provider.close(() => resolve()));
      }
    }
  },
);

test(
  "DSH workflow cancellation closes an in-flight provider stream without replay or a candidate",
  { timeout: 45000 },
  async () => {
    const r = await run();
    let calls = 0;
    let announceStart!: () => void;
    let announceClose!: () => void;
    const started = new Promise<void>((resolve) => {
      announceStart = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      announceClose = resolve;
    });
    const provider = createServer(async (req, res) => {
      for await (const _ of req) {
      }
      calls++;
      res.on("close", announceClose);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        'event: message_start\ndata: {"type":"message_start","message":{"id":"cancel-fixture","type":"message","role":"assistant","content":[],"model":"deepseek-flash","usage":{"input_tokens":100,"output_tokens":0}}}\n\n',
      );
      announceStart();
      // Deliberately never finish: cancellation must terminate the actual stream.
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    process.env.MODEL_BASE_URL = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
    const controller = new AbortController();
    const root = path.join(process.env.DATA_DIR!, "dsh-runs");
    const before = new Set(await readdir(root).catch(() => [] as string[]));
    const execution = dshWorkflow.execute({
      handler: webAppHandler,
      project: { id: r.pid, kind: "web_app" },
      input: { prompt: "Create app", attachments: [] },
      base: null,
      signal: controller.signal,
      run: r,
      transition: async () => {},
    });
    // Register rejection handling immediately, before abort can reject the promise.
    const rejected = assert.rejects(execution);
    try {
      await started;
      assert.equal(
        (await readdir(root)).filter((name) => !before.has(name)).length,
        1,
      );
      controller.abort(new Error("Explicit test cancellation"));
      await rejected;
      await closed;
      assert.equal(calls, 1);
      assert.equal(
        (
          await query(
            "SELECT count(*)::int n FROM agent_model_calls WHERE run_id=$1",
            [r.id],
          )
        ).rows[0].n,
        1,
      );
      const added = (await readdir(root)).filter((name) => !before.has(name));
      assert.deepEqual(added, []);
    } finally {
      controller.abort();
      provider.closeAllConnections();
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
  },
);

test(
  "DSH turn-stopping guard steers a web turn that ended without project files",
  { timeout: 90000 },
  async () => {
    const r = await run();
    process.env.FORMA_WEB_WORKSPACE = "process";
    process.env.FORMA_SANDBOX_MODE = "process";
    let calls = 0;
    const bodies: string[] = [];
    const provider = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      bodies.push(body);
      calls++;
      const messageStart = {
        type: "message_start",
        message: {
          id: `guard-${calls}`,
          type: "message",
          role: "assistant",
          content: [],
          model: "deepseek-flash",
          usage: { input_tokens: 100, output_tokens: 0 },
        },
      };
      let events: unknown[];
      if (calls === 1) {
        events = [
          messageStart,
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "text_delta",
              text: "Implementation complete.",
            },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 20 },
          },
          { type: "message_stop" },
        ];
      } else {
        const name = calls === 2 ? "workspace_write" : "workspace_submit";
        const input =
          calls === 2
            ? {
                path: "project/index.html",
                content:
                  '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Recovered</title></head><body><main><h1>Recovered</h1><button id="start">开始</button></main><script>let n=0;setInterval(()=>{document.querySelector("h1").textContent="Recovered "+(++n)},100)</script></body></html>',
              }
            : { summary: "Created the web project after the completion guard" };
        events = [
          messageStart,
          {
            type: "content_block_start",
            index: 0,
            content_block: {
              type: "tool_use",
              id: `guard-call-${calls}`,
              name,
              input: {},
            },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "input_json_delta",
              partial_json: JSON.stringify(input),
            },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "tool_use" },
            usage: { output_tokens: 20 },
          },
          { type: "message_stop" },
        ];
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        events
          .map(
            (event) =>
              `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
          )
          .join(""),
      );
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    process.env.MODEL_BASE_URL = `http://127.0.0.1:${(provider.address() as any).port}`;
    try {
      const result = await dshWorkflow.execute({
        handler: webAppHandler,
        project: { id: r.pid, kind: "web_app" },
        input: { prompt: "Build a small web app", attachments: [] },
        base: null,
        signal: new AbortController().signal,
        run: r,
        transition: async () => {},
      });
      assert.equal(calls, 3);
      assert.match(bodies[1], /host completion audit/i);
      assert.equal(result.artifact.kind, "web_app");
      assert.equal(
        (
          await query(
            "SELECT count(*)::int n FROM agent_model_calls WHERE run_id=$1",
            [r.id],
          )
        ).rows[0].n,
        3,
      );
    } finally {
      process.env.FORMA_WEB_WORKSPACE = "disabled";
      provider.closeAllConnections();
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
  },
);
