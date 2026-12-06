import { registerSlideEditing } from "./slide-editing.js";
import { registerWebEditing } from "./web-editing.js";
import { runDto, eventDto, versionDto } from "./public-dto.js";
import { PPTX_EXPORTER } from "./export-config.js";
import { ThemeId } from "./themes.js";
import { SlideSelection } from "./slide-target.js";
import { inspectNativePptxGeometry } from "./native-pptx-targets.js";
import { createNativeBackgroundPreviews } from "./dsh/native-pptx.js";
import { latestResearchReport } from "./research-store.js";
import { getArtifactHandler } from "./handlers.js";
import { InputError } from "./config.js";
import { randomBytes } from "node:crypto";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastStatic from "@fastify/static";
import rateLimit from "@fastify/rate-limit";
import path from "node:path";
import { existsSync } from "node:fs";
import { z } from "zod";
import { initDb, query, tx, id, hash, closeDb } from "./db.js";
import { initStore, put, get } from "./store.js";
import { detect } from "./attachments.js";
import { createRun, startWorker } from "./jobs.js";
import { providerReady } from "./model.js";
import {
  MAX_ATTACHMENTS_PER_RUN,
  MAX_PROJECT_DATA_TOTAL_BYTES,
  MAX_PROJECT_DATA_VALUE_BYTES,
  MAX_PROMPT_CHARS,
} from "./limits.js";
await initDb();
await initStore();
export const app = Fastify({ logger: true, bodyLimit: 4 * 1024 * 1024 });
await app.register(cookie);
await app.register(multipart, {
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});
await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
app.addHook("onRequest", async (req, reply) => {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  if (!req.url.startsWith("/api/")) return;
  reply.header("Cache-Control", "no-store");
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.headers.origin;
    const allowed = process.env.APP_ORIGIN || `http://${req.headers.host}`;
    if (origin && origin !== allowed)
      return reply.code(403).send({ error: "跨来源写入被拒绝" });
    if (
      req.url !== "/api/session" &&
      !req.headers["content-type"]
        ?.toLowerCase()
        .startsWith("multipart/form-data;") &&
      !req.headers["content-type"]?.startsWith("application/json")
    )
      return reply.code(415).send({ error: "需要 JSON 请求" });
  }
  if (req.url === "/api/session" || req.url === "/api/config") return;
  const token = req.cookies.atoms_session;
  if (!token) return reply.code(401).send({ error: "请刷新页面建立会话" });
  const s = (
    await query(
      "SELECT id FROM sessions WHERE token_hash=$1 AND expires_at>now()",
      [hash(token)],
    )
  ).rows[0];
  if (!s) return reply.code(401).send({ error: "会话已失效" });
  (req as any).visitor = s.id;
});
app.setErrorHandler((e: any, req, reply) => {
  if (e.validation || e instanceof z.ZodError)
    return reply.code(400).send({ error: "输入格式不正确" });
  if (e instanceof InputError)
    return reply.code(e.statusCode).send({ error: e.message });
  if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500)
    return reply
      .code(e.statusCode)
      .send({ error: "请求无法处理，请检查格式与大小" });
  req.log.error({ err: e }, "Unhandled request failure");
  reply
    .code(500)
    .send({ error: "服务暂时不可用，请稍后重试", requestId: req.id });
});
const owner = (r: any) => r.visitor as string;
const backgroundTasks = new Map<string, Promise<string[]>>();
async function ensureNativeBackgroundKeys(version: any): Promise<string[]> {
  if (!version?.native_pptx_key) return [];
  if (Array.isArray(version.native_background_keys))
    return version.native_background_keys;
  const existing = backgroundTasks.get(version.id);
  if (existing) return existing;
  const task = (async () => {
    try {
      const previews = await createNativeBackgroundPreviews(
        await get(version.native_pptx_key),
        process.env.DATA_DIR || ".data",
      );
      const keys = previews.map(
        (_, index) =>
          `native-backgrounds/${version.project_id}/${version.id}/${index}.png`,
      );
      await Promise.all(
        previews.map((bytes, index) => put(keys[index], bytes, "image/png")),
      );
      await query("UPDATE versions SET native_background_keys=$2 WHERE id=$1", [
        version.id,
        JSON.stringify(keys),
      ]);
      version.native_background_keys = keys;
      return keys;
    } catch (error) {
      app.log.error(
        { err: error },
        "Native background preview generation failed",
      );
      return [];
    } finally {
      backgroundTasks.delete(version.id);
    }
  })();
  backgroundTasks.set(version.id, task);
  return task;
}
async function project(r: any, pid: string) {
  const p = (
    await query("SELECT * FROM projects WHERE id=$1 AND owner_id=$2", [
      pid,
      owner(r),
    ])
  ).rows[0];
  if (!p) throw new InputError("项目不存在或无权访问");
  return p;
}
registerSlideEditing(app, project);
registerWebEditing(app, project);
app.post("/api/session", async (req, reply) => {
  let token = req.cookies.atoms_session;
  if (
    token &&
    (
      await query(
        "SELECT id FROM sessions WHERE token_hash=$1 AND expires_at>now()",
        [hash(token)],
      )
    ).rows.length
  )
    return { ok: true };
  token = randomBytes(32).toString("hex");
  await query("INSERT INTO sessions(id,token_hash) VALUES($1,$2)", [
    id(),
    hash(token),
  ]);
  reply.setCookie("atoms_session", token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return { ok: true };
});
app.get("/api/config", async () => ({
  modelReady: providerReady(),
  projectKinds: ["web_app", "slides"],
  storage: process.env.DATABASE_URL
    ? "PostgreSQL"
    : "本地 PostgreSQL 兼容开发库",
}));
app.get(
  "/api/projects",
  async (req) =>
    (
      await query(
        "SELECT id,kind,title,current_version,revision,active_run,updated_at FROM projects WHERE owner_id=$1 ORDER BY updated_at DESC",
        [owner(req)],
      )
    ).rows,
);
app.post("/api/projects", async (req) => {
  const b = z
    .object({
      kind: z.enum(["web_app", "slides"]),
      title: z.string().max(120).default("未命名项目"),
    })
    .parse(req.body);
  return tx(async (q) => {
    // Serialize admission per visitor, not just the frontend click.
    await q("SELECT id FROM sessions WHERE id=$1 FOR UPDATE", [owner(req)]);
    const count = (
      await q("SELECT count(*)::int n FROM projects WHERE owner_id=$1", [
        owner(req),
      ])
    ).rows[0].n;
    if (count >= 30) throw new InputError("最多30个项目");
    const pid = id();
    await q(
      "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,$3,$4)",
      [pid, owner(req), b.kind, b.title],
    );
    return { id: pid };
  });
});
app.get("/api/projects/:id", async (req) => {
  const p = await project(req, (req.params as any).id);
  const messages = (
    await query(
      "SELECT * FROM messages WHERE project_id=$1 ORDER BY created_at",
      [p.id],
    )
  ).rows;
  const attachments = (
    await query(
      "SELECT id,name,mime,size,status,error,normalized FROM attachments WHERE project_id=$1 AND derived_from IS NULL ORDER BY created_at",
      [p.id],
    )
  ).rows.map((a) => ({
    ...a,
    normalized: a.normalized
      ? { warnings: a.normalized.warnings, pages: a.normalized.pages }
      : null,
  }));
  const versions = (
    await query(
      "SELECT id,parent_id,title,checks,created_at FROM versions WHERE project_id=$1 ORDER BY created_at DESC",
      [p.id],
    )
  ).rows;
  const imageAssets = (
    await query(
      "SELECT id,name,mime,size,status FROM attachments WHERE project_id=$1 AND status='ready' AND mime LIKE 'image/%' ORDER BY created_at",
      [p.id],
    )
  ).rows;
  const run =
    (
      await query(
        "SELECT id,status,stage,error,result_version,input FROM runs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1",
        [p.id],
      )
    ).rows[0] || null;
  const version = p.current_version
    ? (
        await query("SELECT * FROM versions WHERE id=$1 AND project_id=$2", [
          p.current_version,
          p.id,
        ])
      ).rows[0]
    : null;
  const artifact = version
    ? getArtifactHandler(p.kind).preparePreview(
        JSON.parse((await get(version.object_key)).toString()),
      )
    : null;
  if (artifact && version?.native_pptx_key) {
    (artifact as any).nativePreviewUrls = (
      version.native_preview_keys || []
    ).map(
      (_: unknown, index: number) =>
        `/api/versions/${version.id}/previews/${index}`,
    );
    const backgroundKeys = await ensureNativeBackgroundKeys(version);
    (artifact as any).nativeBackgroundUrls = backgroundKeys.map(
      (_: unknown, index: number) =>
        `/api/versions/${version.id}/backgrounds/${index}`,
    );
  }
  if (artifact && version?.sandbox_bundle_key && version.preview_token) {
    const previewOrigin =
      process.env.PREVIEW_ORIGIN ||
      `http://localhost:${process.env.PREVIEW_PORT || 4312}`;
    (artifact as any).sandboxPreviewUrl =
      `${previewOrigin}/sandbox/${version.preview_token}/${String(
        version.sandbox_entry || "index.html",
      )
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`;
    (artifact as any).sandboxFiles = version.sandbox_files || [];
    (artifact as any).qaImageUrls = (version.sandbox_qa_keys || []).map(
      (_: unknown, index: number) =>
        `/api/versions/${version.id}/sandbox-qa/${index}`,
    );
  }
  return {
    ...p,
    messages,
    comments: (
      await query(
        "SELECT id,version_id,target,quote,content,resolved,created_at FROM slide_comments WHERE project_id=$1 ORDER BY created_at",
        [p.id],
      )
    ).rows,
    attachments,
    imageAssets,
    versions,
    run,
    research: await latestResearchReport(p.id),
    artifact,
    checks: version?.checks || [],
    exportJob:
      (
        await query(
          "SELECT id,status,version_id,error,warnings,request_seq::text,revision,created_at FROM exports WHERE project_id=$1 AND exporter=$2 ORDER BY request_seq DESC,created_at DESC,id DESC LIMIT 1",
          [p.id, PPTX_EXPORTER],
        )
      ).rows[0] || null,
  };
});
app.post(
  "/api/projects/:id/attachments",
  { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
  async (req) => {
    const p = await project(req, (req.params as any).id);
    const count = (
      await query(
        "SELECT count(*)::int n FROM attachments WHERE project_id=$1 AND derived_from IS NULL",
        [p.id],
      )
    ).rows[0].n;
    if (count >= 30) throw new InputError("项目附件数量已达30个");
    const file = await req.file();
    if (!file) throw new InputError("缺少文件");
    const bytes = await file.toBuffer(),
      mime = (() => {
        try {
          return detect(file.filename, bytes);
        } catch (e) {
          throw new InputError((e as Error).message);
        }
      })(),
      aid = id(),
      key = `attachments/${p.id}/${aid}`;
    await tx(async (q) => {
      await q("SELECT id FROM projects WHERE id=$1 FOR UPDATE", [p.id]);
      const total = (
        await q(
          "SELECT count(*)::int n FROM attachments WHERE project_id=$1 AND derived_from IS NULL",
          [p.id],
        )
      ).rows[0].n;
      if (total >= 30) throw new InputError("项目附件数量已达30个");
      await put(key, bytes, mime);

      await q(
        "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          aid,
          p.id,
          path.basename(file.filename),
          mime,
          bytes.length,
          hash(bytes),
          key,
          "uploaded",
        ],
      );
    });
    return { id: aid };
  },
);
app.get("/api/attachments/:id", async (req) => {
  const a = (
    await query(
      "SELECT a.id,a.name,a.mime,a.size,a.status,a.error,a.normalized FROM attachments a JOIN projects p ON p.id=a.project_id WHERE a.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!a) throw new InputError("附件不存在或无权访问", 404);
  return {
    ...a,
    normalized: a.normalized
      ? { warnings: a.normalized.warnings, pages: a.normalized.pages }
      : null,
  };
});
app.post(
  "/api/attachments/:id/retry",
  { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
  async (req) =>
    tx(async (q) => {
      const a = (
        await q(
          "SELECT a.id,a.status,p.id project_id,p.active_run FROM attachments a JOIN projects p ON p.id=a.project_id WHERE a.id=$1 AND p.owner_id=$2 FOR UPDATE OF a",
          [(req.params as any).id, owner(req)],
        )
      ).rows[0];
      if (!a) throw new InputError("附件不存在或无权访问", 404);
      if (a.status === "uploaded" || a.status === "processing") return a;
      if (a.active_run)
        throw new InputError("项目任务执行中，不能重新解析附件", 409);
      if (a.status === "ready") {
        const children = (
          await q("SELECT id FROM attachments WHERE derived_from=$1", [a.id])
        ).rows.map((row: any) => row.id);
        if (children.length) {
          const ids = new Set(children);
          const versions = (
            await q("SELECT object_key FROM versions WHERE project_id=$1", [
              a.project_id,
            ])
          ).rows;
          for (const version of versions) {
            const artifact = JSON.parse(
              (await get(version.object_key)).toString(),
            );
            if (
              artifact.kind === "slides" &&
              artifact.slides?.some((slide: any) => ids.has(slide.imageId))
            )
              throw new InputError(
                "该附件提取的原图已被保存版本引用；请新建项目或重新上传附件，不能覆盖旧版本资源",
                409,
              );
          }
        }
      }
      await q(
        "UPDATE attachments SET status='uploaded',error=NULL,normalized=NULL,claim=NULL,lease_until=NULL WHERE id=$1",
        [a.id],
      );
      return { id: a.id, status: "uploaded" };
    }),
);
app.get("/api/attachments/:id/content", async (req, reply) => {
  const a = (
    await query(
      "SELECT a.* FROM attachments a JOIN projects p ON p.id=a.project_id WHERE a.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!a || !a.mime.startsWith("image/"))
    return reply.code(404).send({ error: "图片不存在" });
  return reply.type(a.mime).send(await get(a.object_key));
});
app.post(
  "/api/projects/:id/runs",
  { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } },
  async (req) => {
    if (!providerReady())
      throw new InputError("模型尚未配置，不能开始生成；不会使用模拟结果");
    const b = z
      .object({
        prompt: z.string().trim().min(1).max(MAX_PROMPT_CHARS),
        attachments: z
          .array(z.string().uuid())
          .max(MAX_ATTACHMENTS_PER_RUN)
          .default([]),
        baseRevision: z.number().int().min(0),
        idempotencyKey: z.string().uuid(),
        retryOf: z.string().uuid().optional(),
        commentIds: z.array(z.string().uuid()).min(1).max(20).optional(),
        slideTargets: z.array(SlideSelection).max(20).optional(),
        themeId: ThemeId.optional(),
        mode: z.enum(["create", "deep_research"]).optional(),
        research: z
          .object({
            enabled: z.boolean(),
            maxSources: z.number().int().min(1).max(10).optional(),
          })
          .optional(),
      })
      .parse(req.body);
    return runDto(await createRun((req.params as any).id, owner(req), b));
  },
);
app.get("/api/runs/:id", async (req) => {
  const r = (
    await query(
      "SELECT r.* FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!r) throw new InputError("任务不存在");
  const after = z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .parse((req.query as any).afterSeq || 0);
  return {
    ...runDto(r),
    events: (
      await query(
        "SELECT seq,type,payload FROM events WHERE run_id=$1 AND seq>$2 ORDER BY seq",
        [r.id, after],
      )
    ).rows.map(eventDto),
  };
});
app.get("/api/runs/:id/events", async (req, reply) => {
  const rid = (req.params as any).id;
  const r = (
    await query(
      "SELECT r.id FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=$1 AND p.owner_id=$2",
      [rid, owner(req)],
    )
  ).rows[0];
  if (!r) throw new InputError("任务不存在");
  let seq = z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .parse(req.headers["last-event-id"] || (req.query as any).afterSeq || 0);
  reply.hijack();
  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const rows = (
        await query(
          "SELECT seq,type,payload FROM events WHERE run_id=$1 AND seq>$2 ORDER BY seq",
          [rid, seq],
        )
      ).rows;
      for (const e of rows) {
        reply.raw.write(
          `id: ${e.seq}\ndata: ${JSON.stringify(eventDto(e))}\n\n`,
        );
        seq = e.seq;
      }
      const live = (await query("SELECT status FROM runs WHERE id=$1", [rid]))
        .rows[0];
      if (!["queued", "running"].includes(live.status)) {
        clearInterval(timer);
        reply.raw.end();
      } else reply.raw.write(": heartbeat\n\n");
    } catch {
      clearInterval(timer);
      reply.raw.end();
    } finally {
      busy = false;
    }
  }, 1000);
  reply.raw.on("close", () => clearInterval(timer));
});
app.post("/api/projects/:id/restore", async (req) => {
  const b = z
    .object({ versionId: z.string().uuid(), revision: z.number().int() })
    .parse(req.body);
  return tx(async (q) => {
    const p = (
      await q("SELECT * FROM projects WHERE id=$1 AND owner_id=$2 FOR UPDATE", [
        (req.params as any).id,
        owner(req),
      ])
    ).rows[0];
    if (!p) throw new InputError("项目不存在");
    if (p.active_run || p.revision !== b.revision)
      throw new InputError("项目忙碌或版本已变化");
    const v = (
      await q("SELECT * FROM versions WHERE id=$1 AND project_id=$2", [
        b.versionId,
        p.id,
      ])
    ).rows[0];
    if (!v) throw new InputError("版本不存在");
    await q(
      "UPDATE projects SET current_version=$2,revision=revision+1,updated_at=now() WHERE id=$1",
      [p.id, v.id],
    );
    return { ok: true };
  });
});
app.get("/api/versions/:id", async (req) => {
  const v = (
    await query(
      "SELECT v.* FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!v) throw new InputError("版本不存在或无权访问");
  const artifact = JSON.parse((await get(v.object_key)).toString());
  if (v.native_pptx_key) {
    artifact.nativePreviewUrls = (v.native_preview_keys || []).map(
      (_: unknown, index: number) => `/api/versions/${v.id}/previews/${index}`,
    );
    artifact.nativeBackgroundUrls = (await ensureNativeBackgroundKeys(v)).map(
      (_: unknown, index: number) =>
        `/api/versions/${v.id}/backgrounds/${index}`,
    );
  }
  if (v.sandbox_bundle_key && v.preview_token) {
    const previewOrigin =
      process.env.PREVIEW_ORIGIN ||
      `http://localhost:${process.env.PREVIEW_PORT || 4312}`;
    artifact.sandboxPreviewUrl = `${previewOrigin}/sandbox/${v.preview_token}/${String(
      v.sandbox_entry || "index.html",
    )
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
    artifact.sandboxFiles = v.sandbox_files || [];
    artifact.qaImageUrls = (v.sandbox_qa_keys || []).map(
      (_: unknown, index: number) =>
        `/api/versions/${v.id}/sandbox-qa/${index}`,
    );
  }
  return {
    ...versionDto(v),
    artifact,
  };
});
app.get("/api/versions/:id/previews/:index", async (req, reply) => {
  const v = (
    await query(
      "SELECT v.native_preview_keys FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!v?.native_preview_keys?.length)
    throw new InputError("原生预览不存在", 404);
  const index = z.coerce
    .number()
    .int()
    .min(0)
    .max(v.native_preview_keys.length - 1)
    .parse((req.params as any).index);
  return reply.type("image/png").send(await get(v.native_preview_keys[index]));
});
app.get("/api/versions/:id/backgrounds/:index", async (req, reply) => {
  let v = (
    await query(
      "SELECT v.* FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!v?.native_pptx_key) throw new InputError("原生文字背景预览不存在", 404);
  const keys = await ensureNativeBackgroundKeys(v);
  if (!keys.length) throw new InputError("原生文字背景预览不存在", 404);
  const index = z.coerce
    .number()
    .int()
    .min(0)
    .max(keys.length - 1)
    .parse((req.params as any).index);
  return reply.type("image/png").send(await get(keys[index]));
});
app.get("/api/versions/:id/native-targets", async (req) => {
  const v = (
    await query(
      "SELECT v.id,v.object_key,v.native_pptx_key FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!v?.native_pptx_key)
    throw new InputError("当前版本没有原生PPTX文本框", 404);
  const artifact = JSON.parse((await get(v.object_key)).toString());
  if (artifact?.kind !== "slides" || !Array.isArray(artifact.slides))
    throw new InputError("当前版本不是演示文稿");
  return inspectNativePptxGeometry(
    await get(v.native_pptx_key),
    artifact.slides.map((slide: any) => String(slide.id)),
  );
});
app.get("/api/versions/:id/sandbox-qa/:index", async (req, reply) => {
  const v = (
    await query(
      "SELECT v.sandbox_qa_keys FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!v?.sandbox_qa_keys?.length)
    throw new InputError("浏览器验收截图不存在", 404);
  const index = z.coerce
    .number()
    .int()
    .min(0)
    .max(v.sandbox_qa_keys.length - 1)
    .parse((req.params as any).index);
  return reply.type("image/png").send(await get(v.sandbox_qa_keys[index]));
});
app.post("/api/versions/:id/exports", async (req) => {
  const v = (
    await query(
      "SELECT v.*,p.kind FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
      [(req.params as any).id, owner(req)],
    )
  ).rows[0];
  if (!v || v.kind !== "slides")
    throw new InputError("仅演示文稿支持 PPTX 导出");
  const eid = id();
  if (v.native_pptx_key) {
    await query(
      "INSERT INTO exports(id,project_id,version_id,exporter,status,object_key,request_seq) VALUES($1,$2,$3,$4,'succeeded',$5,nextval('export_request_sequence')) ON CONFLICT(version_id,exporter) DO UPDATE SET status='succeeded',object_key=$5,error=NULL,request_seq=nextval('export_request_sequence'),revision=exports.revision+1",
      [eid, v.project_id, v.id, PPTX_EXPORTER, v.native_pptx_key],
    );
    return (
      await query(
        "SELECT id,status,version_id,error,warnings,request_seq::text,revision,created_at FROM exports WHERE version_id=$1 AND exporter=$2",
        [v.id, PPTX_EXPORTER],
      )
    ).rows[0];
  }
  await query(
    "INSERT INTO exports(id,project_id,version_id,exporter,status,request_seq) VALUES($1,$2,$3,$4,'queued',nextval('export_request_sequence')) ON CONFLICT(version_id,exporter) DO UPDATE SET status=CASE WHEN exports.status='failed' THEN 'queued' ELSE exports.status END,error=NULL,request_seq=nextval('export_request_sequence'),revision=exports.revision+1",
    [eid, v.project_id, v.id, PPTX_EXPORTER],
  );
  return (
    await query(
      "SELECT id,status,version_id,error,warnings,request_seq::text,revision,created_at FROM exports WHERE version_id=$1 AND exporter=$2",
      [v.id, PPTX_EXPORTER],
    )
  ).rows[0];
});
async function authorizedExport(req: any) {
  const e = (
    await query(
      "SELECT e.* FROM exports e JOIN projects p ON p.id=e.project_id WHERE e.id=$1 AND p.owner_id=$2",
      [req.params.id, owner(req)],
    )
  ).rows[0];
  if (!e) throw new InputError("导出不存在");
  return e;
}
app.get("/api/exports/:id", async (req) => {
  const e = await authorizedExport(req);
  return {
    id: e.id,
    status: e.status,
    version_id: e.version_id,
    error: e.error,
    warnings: e.warnings,
    request_seq: String(e.request_seq),
    revision: e.revision,
    created_at: e.created_at,
  };
});
app.get("/api/exports/:id/download", async (req, reply) => {
  const e = await authorizedExport(req);
  if (e.status !== "succeeded") throw new InputError("文件尚未准备好");
  return reply
    .header(
      "Content-Disposition",
      `attachment; filename="presentation-${e.version_id.slice(0, 8)}.pptx"`,
    )
    .type(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    )
    .send(await get(e.object_key));
});
app.get("/api/projects/:id/data/:key", async (req) => {
  await project(req, (req.params as any).id);
  const key = z
    .string()
    .regex(/^[\w.:-]{1,80}$/)
    .parse((req.params as any).key);
  const v = (
    await query(
      "SELECT value FROM project_data WHERE project_id=$1 AND key=$2",
      [(req.params as any).id, key],
    )
  ).rows[0];
  return { value: v?.value ?? null };
});
app.put("/api/projects/:id/data/:key", async (req) => {
  const p = await project(req, (req.params as any).id),
    key = z
      .string()
      .regex(/^[\w.:-]{1,80}$/)
      .parse((req.params as any).key);
  const value = z.object({ value: z.json() }).parse(req.body).value,
    serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > MAX_PROJECT_DATA_VALUE_BYTES)
    throw new InputError("单个持久化值最大2MB");
  await tx(async (q) => {
    await q("SELECT id FROM projects WHERE id=$1 FOR UPDATE", [p.id]);
    const size = (
      await q(
        "SELECT coalesce(sum(octet_length(value::text)),0)::int n FROM project_data WHERE project_id=$1 AND key<>$2",
        [p.id, key],
      )
    ).rows[0].n;
    if (size + Buffer.byteLength(serialized) > MAX_PROJECT_DATA_TOTAL_BYTES)
      throw new InputError("项目持久化数据超过10MB");
    await q(
      "INSERT INTO project_data(project_id,key,value) VALUES($1,$2,$3) ON CONFLICT(project_id,key) DO UPDATE SET value=$3,updated_at=now()",
      [p.id, key, serialized],
    );
  });
  return { ok: true };
});
app.delete("/api/projects/:id/data/:key", async (req) => {
  await project(req, (req.params as any).id);
  const key = z
    .string()
    .regex(/^[\w.:-]{1,80}$/)
    .parse((req.params as any).key);
  await query("DELETE FROM project_data WHERE project_id=$1 AND key=$2", [
    (req.params as any).id,
    key,
  ]);
  return { ok: true };
});
app.get("/health", async () => ({ ok: true }));
if (existsSync(path.resolve("dist/index.html"))) {
  await app.register(fastStatic, {
    root: path.resolve("dist"),
    wildcard: true,
  });
  app.setNotFoundHandler((req, reply) =>
    req.url.startsWith("/api/") || req.url.startsWith("/assets/")
      ? reply.code(404).send({ error: "资源不存在" })
      : reply.sendFile("index.html"),
  );
}
if (process.env.RUN_WORKER !== "false") {
  const stopWorker = startWorker();
  app.addHook("onClose", async () => {
    await stopWorker();
  });
}
if (process.env.NO_LISTEN !== "true") {
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await app.close();
      await closeDb();
    } catch (err) {
      app.log.error(err);
      process.exitCode = 1;
    }
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  try {
    const preview = await (await import("./preview.js")).startPreview();
    // Register before listen: Fastify rejects lifecycle hooks added after startup.
    app.addHook("onClose", async () => {
      await preview.close();
    });
    await app.listen({
      port: Number(process.env.PORT || 4310),
      host: "0.0.0.0",
    });
  } catch (err) {
    await shutdown();
    throw err;
  }
}
