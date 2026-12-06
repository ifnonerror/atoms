import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import PptxGenJS from "pptxgenjs";
import sharp from "sharp";

process.env.DATA_DIR = await mkdtemp(
  path.join(os.tmpdir(), "forma-dsh-picture-"),
);
process.env.DATABASE_URL = "";
Object.assign(process.env, {
  MODEL_API_KEY: "fixture-only",
  MODEL_NAME: "deepseek-flash",
  MODEL_BUDGET_MODE: "disabled",
  FORMA_WEB_WORKSPACE: "disabled",
  FORMA_PPT_WORKSPACE: "enabled",
});
const { initDb, closeDb, query, id } = await import("../src/db.js");
const { put } = await import("../src/store.js");
const { Deck } = await import("../src/schema.js");
const { getArtifactHandler } = await import("../src/handlers.js");
const { dshWorkflow } = await import("../src/dsh/workflow.js");
await initDb();

after(async () => {
  await closeDb();
  const directory = path.resolve(process.env.DATA_DIR!);
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
  assert.ok(path.basename(directory).startsWith("forma-dsh-picture-"));
  await rm(directory, { recursive: true, force: true });
});

test(
  "selected picture annotation resizes the exact PPT picture without changing slide count",
  { timeout: 120000 },
  async () => {
    const image = await sharp({
      create: {
        width: 600,
        height: 800,
        channels: 3,
        background: "#e5e7eb",
      },
    })
      .composite([
        {
          input: await sharp({
            create: {
              width: 400,
              height: 180,
              channels: 3,
              background: "#2563eb",
            },
          })
            .png()
            .toBuffer(),
          left: 100,
          top: 250,
        },
      ])
      .png()
      .toBuffer();
    const pptx = new PptxGenJS();
    const firstSlide = pptx.addSlide();
    firstSlide.addText("Selected picture", {
      x: 0.5,
      y: 0.4,
      w: 4,
      h: 0.7,
    });
    firstSlide.addImage({
      data: "image/png;base64," + image.toString("base64"),
      x: 4,
      y: 1,
      w: 4,
      h: 4.5,
    });
    pptx.addSlide().addText("Unrelated slide", {
      x: 0.5,
      y: 0.5,
      w: 5,
      h: 1,
    });
    const pptxBytes = Buffer.from(
      (await pptx.write({ outputType: "nodebuffer" })) as ArrayBuffer,
    );
    const base = Deck.parse({
      kind: "slides",
      schemaVersion: 1,
      title: "Picture edit",
      theme: {
        name: "fixture",
        background: "#FFFFFF",
        foreground: "#111111",
        accent: "#2563EB",
      },
      slides: [
        {
          id: "s1",
          layout: "image",
          title: "Selected picture",
          body: [],
          imageId: id(),
        },
        {
          id: "s2",
          layout: "bullets",
          title: "Unrelated slide",
          body: [],
        },
      ],
    });

    const owner = id(),
      projectId = id(),
      versionId = id(),
      runId = id(),
      claim = id();
    await query("INSERT INTO sessions(id,token_hash) VALUES($1,$1)", [owner]);
    await query(
      "INSERT INTO projects(id,owner_id,kind,title,current_version,revision) VALUES($1,$2,'slides','Picture edit',$3,1)",
      [projectId, owner, versionId],
    );
    const objectKey = `versions/${projectId}/${versionId}.json`,
      pptxKey = `versions/${projectId}/${versionId}.pptx`;
    await Promise.all([
      put(objectKey, JSON.stringify(base), "application/json"),
      put(
        pptxKey,
        pptxBytes,
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ),
    ]);
    await query(
      "INSERT INTO versions(id,project_id,object_key,hash,checks,title,native_pptx_key) VALUES($1,$2,$3,$4,'[]',$5,$6)",
      [versionId, projectId, objectKey, versionId, base.title, pptxKey],
    );
    await query(
      "INSERT INTO runs(id,project_id,base_version,base_revision,input,status,stage,idem,claim,lease_until) VALUES($1,$2,$3,1,$4,'running','generating',$1,$5,now()+interval '2 minutes')",
      [
        runId,
        projectId,
        versionId,
        JSON.stringify({ prompt: "只保留图表部分" }),
        claim,
      ],
    );

    let calls = 0;
    const provider = createServer(async (req, res) => {
      let requestBody = "";
      for await (const chunk of req) requestBody += chunk;
      calls++;
      if (!/"type"\s*:\s*"image"/.test(requestBody)) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("selected picture image block missing");
        return;
      }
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
            id: "crop",
            name: "workspace_resize_picture",
            input: {},
          },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify({
              field: "picture.0",
              scale: 1.2,
            }),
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
          .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
          .join(""),
      );
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    process.env.MODEL_BASE_URL = `http://127.0.0.1:${(provider.address() as any).port}`;
    try {
      const handler = getArtifactHandler("slides");
      const result = await dshWorkflow.execute({
        handler,
        project: { id: projectId, kind: "slides" },
        input: {
          prompt: "只保留图表部分",
          attachments: [],
          comments: [
            {
              target: { slideId: "s1", field: "picture.0" },
              quote: "第 1 张图片",
              content: "只保留图表部分",
            },
          ],
        },
        base,
        signal: new AbortController().signal,
        run: { id: runId, claim, baseVersion: versionId },
        transition: async () => {},
      });
      assert.equal(calls, 1);
      assert.equal(result.artifact.kind, "slides");
      if (result.artifact.kind !== "slides") assert.fail("expected slides");
      assert.equal(result.artifact.slides.length, 2);
      assert.ok(result.native?.pptx);
      const geometry = await (
        await import("../src/native-pptx-targets.js")
      ).inspectNativePptxGeometry(result.native.pptx, ["s1", "s2"]);
      assert.equal(geometry.slides.length, 2);
      const beforeGeometry = await (
        await import("../src/native-pptx-targets.js")
      ).inspectNativePptxGeometry(pptxBytes, ["s1", "s2"]);
      const beforePicture = beforeGeometry.slides[0].targets.find(
        (target) => target.kind === "image",
      );
      const afterPicture = geometry.slides[0].targets.find(
        (target) => target.kind === "image",
      );
      assert.ok(beforePicture && afterPicture);
      assert.ok(afterPicture.w > beforePicture.w);
      assert.ok(afterPicture.h > beforePicture.h);
      const cropped = await (
        await import("../src/native-pptx-targets.js")
      ).extractNativePptxPicture(result.native.pptx, 0, 0);
      assert.equal(cropped.width, 600);
      assert.equal(cropped.height, 800);
    } finally {
      provider.closeAllConnections();
      await new Promise<void>((resolve) =>
        provider.close(() => resolve()),
      );
    }
  },
);
