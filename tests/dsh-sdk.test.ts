import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client";
import { writeDshProfile } from "../src/dsh/profile.js";
const artifact = {
  kind: "web_app",
  schemaVersion: 1,
  title: "DSH tool fixture",
  html: "<main>Hello</main>",
  css: "",
  js: "",
};
test(
  "official DSH loop exposes only submit tool, returns validation errors to model and submits corrected artifact",
  { timeout: 60000 },
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "forma-dsh-sdk-"));
    const requests: any[] = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      if (req.url !== "/anthropic/v1/messages") {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(
          '{"error":{"type":"permission_error","message":"Files API disabled"}}',
        );
        return;
      }
      assert.equal(req.url, "/anthropic/v1/messages");
      const request = JSON.parse(body);
      requests.push(request);
      const candidate = {
        ...artifact,
        js:
          requests.length === 1
            ? "const =;"
            : "document.querySelector('main').textContent='Working';",
      };
      const events = [
        {
          type: "message_start",
          message: {
            id: "msg_fixture",
            type: "message",
            role: "assistant",
            content: [],
            model: "deepseek-flash",
            usage: { input_tokens: 100, output_tokens: 0 },
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "call_" + requests.length,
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
          delta: { stop_reason: "tool_use", stop_sequence: null },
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
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const overlay = await writeDshProfile(
      dir,
      "deepseek-flash",
      `http://127.0.0.1:${port}/anthropic`,
    );
    const h = new DeepSeekHarness({
      profile: "sdk-minimal",
      dshHome: path.join(dir, "home"),
      cwd: dir,
      processCwd: process.cwd(),
      patches: [overlay],
      model: "deepseek-flash",
      initializeTimeoutMs: 30000,
      requestTimeoutMs: 25000,
      env: {
        ...(process.platform === "linux"
          ? { NARB_DISABLE_NATIVE_CACHE: "1" }
          : {}),
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        USERPROFILE: dir,
        DEEPSEEK_API_KEY: "fixture-no-secret",
        FORMA_ARTIFACT_OUTPUT: path.join(dir, "artifact.json"),
        FORMA_ARTIFACT_POLICY: JSON.stringify({ kind: "web_app" }),
        DSH_SYSTEM_PROMPT:
          "Create an app. Submit using submit_artifact; correct definite validation failures.",
      },
    });
    try {
      const result = await h.run([
        { type: "text", text: "Generate a simple interactive application." },
        {
          type: "image",
          mimeType: "image/png",
          data: (
            await sharp({
              create: {
                width: 16,
                height: 16,
                channels: 3,
                background: "#FF5500",
              },
            })
              .png()
              .toBuffer()
          ).toString("base64"),
        },
      ]);
      assert.equal(requests.length, 2);
      assert.equal(requests[0].dsh_session_log, undefined);
      assert.ok(
        requests[0].messages.some((m: any) =>
          m.content?.some(
            (b: any) => b.type === "image" && b.source?.type === "base64",
          ),
        ),
      );
      for (const r of requests)
        assert.deepEqual(
          r.tools.map((t: any) => t.name),
          ["submit_artifact"],
        );
      assert.match(
        JSON.stringify(requests[1].messages),
        /Transform failed|Unexpected/,
      );
      const saved = JSON.parse(
        await readFile(path.join(dir, "artifact.json"), "utf8"),
      );
      assert.match(saved.artifact.js, /Working/);
      assert.ok(
        saved.checks.some(
          (c: any) => c.scope === "JavaScript 语法" && c.status === "passed",
        ),
      );
      assert.ok(result.events.some((e) => e.type === "tool/result"));
    } finally {
      await h.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
      assert.ok(path.basename(dir).startsWith("forma-dsh-sdk-"));
      await rm(dir, { recursive: true, force: true });
    }
  },
);
