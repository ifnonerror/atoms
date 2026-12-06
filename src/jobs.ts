import { monetaryBudgetEnabled } from "./budget-config.js";
import { MAX_ATTACHMENTS_PER_RUN } from "./limits.js";
import { targetValue, type SlideSelectionData } from "./slide-target.js";
import { Deck } from "./schema.js";
import { dshWorkflow } from "./dsh/workflow.js";
import { bindValidationReport } from "./validation-report.js";
import { ThemeId, type ThemeIdValue } from "./themes.js";
import { InputError } from "./config.js";
import { query, tx, id, event, hash } from "./db.js";
import { get, put } from "./store.js";
import { getArtifactHandler } from "./handlers.js";
import { getExportAdapter } from "./export-adapters.js";
import { parseAttachment } from "./parse-attachment.js";
export async function createRun(
  projectId: string,
  owner: string,
  body: {
    prompt: string;
    attachments: string[];
    baseRevision: number;
    idempotencyKey: string;
    retryOf?: string;
    commentIds?: string[];
    slideTargets?: SlideSelectionData[];
    themeId?: ThemeIdValue;
    mode?: "create" | "deep_research";
    research?: {
      enabled: boolean;
      maxSources?: number;
    };
  },
) {
  return tx(async (q) => {
    const p = (
      await q("SELECT * FROM projects WHERE id=$1 AND owner_id=$2 FOR UPDATE", [
        projectId,
        owner,
      ])
    ).rows[0];
    if (!p) throw new InputError("项目不存在");
    if (
      body.themeId !== undefined &&
      (p.kind !== "slides" || !ThemeId.safeParse(body.themeId).success)
    )
      throw new InputError("主题只适用于演示文稿且必须是受支持预设");
    const prev = (
      await q("SELECT * FROM runs WHERE project_id=$1 AND idem=$2", [
        p.id,
        body.idempotencyKey,
      ])
    ).rows[0];
    if (prev) {
      const prior = prev.input;
      if (
        prior.prompt !== body.prompt ||
        prior.baseRevision !== body.baseRevision ||
        JSON.stringify(prior.attachments) !==
          JSON.stringify(body.attachments) ||
        (prior.retryOf ?? null) !== (body.retryOf ?? null) ||
        (prior.themeId ?? null) !== (body.themeId ?? null) ||
        JSON.stringify(prior.commentIds ?? []) !==
          JSON.stringify(body.commentIds ?? []) ||
        JSON.stringify(prior.slideTargets ?? []) !==
          JSON.stringify(body.slideTargets ?? []) ||
        JSON.stringify(prior.mode ?? "create") !==
          JSON.stringify(body.mode ?? "create") ||
        JSON.stringify(prior.research ?? null) !==
          JSON.stringify(body.research ?? null)
      )
        throw new InputError("幂等键已用于不同请求，请使用新的请求标识", 409);
      return prev;
    }
    if (body.retryOf) {
      const previous = (
        await q("SELECT status FROM runs WHERE id=$1 AND project_id=$2", [
          body.retryOf,
          p.id,
        ])
      ).rows[0];
      if (
        !previous ||
        !["failed", "interrupted", "conflicted"].includes(previous.status)
      )
        throw new InputError("只能重试当前项目已失败、中断或冲突的任务");
    }
    if (p.active_run) throw new InputError("项目已有任务执行中");
    if (p.revision !== body.baseRevision)
      throw new InputError("项目版本已变化，请刷新后重试");
    if (new Set(body.attachments).size !== body.attachments.length)
      throw new InputError("附件不可重复选择");
    if (body.attachments.length > MAX_ATTACHMENTS_PER_RUN)
      throw new InputError(`每次最多${MAX_ATTACHMENTS_PER_RUN}个附件`);
    let bytes = 0;
    for (const aid of body.attachments) {
      const a = (
        await q(
          "SELECT size FROM attachments WHERE id=$1 AND project_id=$2 AND status=$3",
          [aid, p.id, "ready"],
        )
      ).rows[0];
      if (!a) throw new InputError("附件不存在或未就绪");
      bytes += a.size;
    }
    if (bytes > 20 * 1024 * 1024) throw new InputError("附件总量超过20MB");
    await q("SELECT id FROM quota_guard WHERE id=1 FOR UPDATE");
    const visitorRuns = (
      await q(
        "SELECT count(*)::int n FROM runs r JOIN projects p ON p.id=r.project_id WHERE p.owner_id=$1 AND r.created_at>now()-interval '24 hours'",
        [owner],
      )
    ).rows[0].n;
    if (
      monetaryBudgetEnabled() &&
      visitorRuns >= Number(process.env.VISITOR_DAILY_RUN_LIMIT || 20)
    )
      throw new InputError("当前访客24小时生成次数已达上限", 429);
    const outstanding = (
      await q(
        "SELECT count(*)::int n FROM runs WHERE status IN ('queued','running')",
      )
    ).rows[0].n;
    if (outstanding >= Number(process.env.GLOBAL_OUTSTANDING_RUN_LIMIT || 8))
      throw new InputError("全站任务已满，请稍后再试", 429);
    const quota = await q(
      "SELECT count(*)::int n FROM runs WHERE created_at>now()-interval '24 hours'",
    );
    if (
      monetaryBudgetEnabled() &&
      quota.rows[0].n >= Number(process.env.DAILY_RUN_LIMIT || 100)
    )
      throw new InputError("今日生成次数上限已达到");
    let comments;
    if (body.commentIds || body.slideTargets?.length) {
      if (
        p.kind !== "slides" ||
        !p.current_version ||
        (body.commentIds &&
          new Set(body.commentIds).size !== body.commentIds.length)
      )
        throw new InputError("定向修改请求无效");
      if (body.commentIds && body.slideTargets?.length)
        throw new InputError("评论与页面选择不能同时提交");
      const row = (
        await q(
          "SELECT object_key FROM versions WHERE id=$1 AND project_id=$2",
          [p.current_version, p.id],
        )
      ).rows[0];
      const deck = Deck.parse(
        JSON.parse((await get(row.object_key)).toString()),
      );
      comments = [];
      if (body.commentIds) {
        for (const cid of body.commentIds) {
          const c = (
            await q(
              "SELECT * FROM slide_comments WHERE id=$1 AND project_id=$2",
              [cid, p.id],
            )
          ).rows[0];
          if (!c || c.resolved || c.version_id !== p.current_version)
            throw new InputError(
              "评论已解决或属于旧版本，请在当前版本重新定位",
              409,
            );
          try {
            targetValue(deck, c.target);
          } catch (e) {
            throw new InputError((e as Error).message);
          }
          comments.push({
            target: c.target,
            quote: c.quote,
            content: c.content,
          });
        }
      } else {
        const seen = new Set<string>();
        for (const selection of body.slideTargets!) {
          const key = `${selection.target.slideId}:${selection.target.field}`;
          if (seen.has(key)) throw new InputError("同一个内容位置不能重复选择");
          seen.add(key);
          let value: string;
          try {
            value = targetValue(deck, selection.target);
          } catch (e) {
            throw new InputError((e as Error).message);
          }
          if (selection.quote && !value.includes(selection.quote))
            throw new InputError("选中的原文已变化，请重新选择内容");
          comments.push({
            target: selection.target,
            quote: selection.quote,
            content: "按本次对话中的要求修改所选内容",
          });
        }
      }
    }
    const savedInput = { ...body, ...(comments ? { comments } : {}) };
    const rid = id();
    await q(
      `INSERT INTO runs(id,project_id,base_version,base_revision,input,status,stage,idem,retry_of) VALUES($1,$2,$3,$4,$5,'queued','waiting',$6,$7)`,
      [
        rid,
        p.id,
        p.current_version,
        p.revision,
        JSON.stringify(savedInput),
        body.idempotencyKey,
        body.retryOf || null,
      ],
    );
    await q(
      "INSERT INTO messages(id,project_id,role,content,run_id,attachment_ids,context) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        id(),
        p.id,
        "user",
        body.prompt,
        rid,
        JSON.stringify(body.attachments),
        JSON.stringify(
          body.slideTargets?.length ? { slideTargets: body.slideTargets } : {},
        ),
      ],
    );
    await q("UPDATE projects SET active_run=$2 WHERE id=$1", [p.id, rid]);
    await event(q, rid, "queued", { message: "请求已接收" });
    return (await q("SELECT * FROM runs WHERE id=$1", [rid])).rows[0];
  });
}
export async function recover() {
  await tx(async (q) => {
    const stale = (
      await q(
        "SELECT id,project_id FROM runs WHERE status='running' AND lease_until<now() ORDER BY project_id,id",
      )
    ).rows;
    for (const candidate of stale) {
      // Same project -> run lock order as version commit, avoiding a recovery/commit deadlock.
      await q("SELECT id FROM projects WHERE id=$1 FOR UPDATE", [
        candidate.project_id,
      ]);
      const r = (
        await q(
          "SELECT * FROM runs WHERE id=$1 AND status='running' AND lease_until<now() FOR UPDATE",
          [candidate.id],
        )
      ).rows[0];
      if (!r) continue;
      await q(
        "UPDATE runs SET status='interrupted',error=$2,claim=NULL,updated_at=now() WHERE id=$1",
        [r.id, "执行中断，结果未知；未自动重复调用模型，可手动重试"],
      );
      await q("UPDATE projects SET active_run=NULL WHERE active_run=$1", [
        r.id,
      ]);
      await event(q, r.id, "interrupted", { message: "执行中断，请明确重试" });
    }
    await q(
      "UPDATE attachments SET status='uploaded',claim=NULL WHERE status='processing' AND lease_until<now()",
    );
    await q(
      "UPDATE exports SET revision=revision+1,status='failed',error='导出进程中断，可重试',claim=NULL WHERE status='running' AND lease_until<now()",
    );
  });
}
export async function processAttachment() {
  const a = await tx(async (q) => {
    const row = (
      await q(
        "SELECT * FROM attachments WHERE status='uploaded' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED",
      )
    ).rows[0];
    if (!row) return null;
    const claim = id();
    await q(
      "UPDATE attachments SET status='processing',claim=$2,lease_until=now()+interval '45 seconds' WHERE id=$1",
      [row.id, claim],
    );
    return { ...row, claim };
  });
  if (!a) return false;
  try {
    const normalized = await parseAttachment(a.name, await get(a.object_key));
    // Claim-scoped immutable objects prevent an expired parser from replacing a retry.
    const derived: {
      image: any;
      key: string;
      size: number;
      label: string;
      index: number;
    }[] = [];
    for (const [index, image] of (normalized.images || []).entries()) {
      const key = `attachment-assets/${a.project_id}/${a.id}/${a.claim}/${index}.png`;
      const bytes = Buffer.from(image.base64!, "base64");
      await put(key, bytes, image.mime);
      derived.push({
        image,
        key,
        size: bytes.length,
        index,
        label: image.source.slideId
          ? `PPT 第${image.source.page || "?"}页内嵌图像`
          : image.source.page
            ? `PDF 第${image.source.page}页原始图像`
            : `模板内嵌图像${index + 1}`,
      });
      image.objectKey = key;
      delete image.base64;
    }
    await tx(async (q) => {
      const ready = await q(
        "UPDATE attachments SET status='ready',normalized=$2,error=NULL,claim=NULL WHERE id=$1 AND claim=$3 AND lease_until>now() RETURNING id",
        [a.id, JSON.stringify(normalized), a.claim],
      );
      if (!ready.rows.length) throw Error("附件处理执行权已失效");
      await q("DELETE FROM attachments WHERE derived_from=$1", [a.id]);
      for (const item of derived) {
        const child = id();
        await q(
          "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status,normalized,derived_from) VALUES($1,$2,$3,$4,$5,$6,$7,'ready',$8,$9)",
          [
            child,
            a.project_id,
            `${a.name} · ${item.label}`,
            "image/png",
            item.size,
            item.image.contentHash,
            item.key,
            JSON.stringify({
              kind: "image",
              text: item.label,
              warnings: [],
              mime: "image/png",
              mode: "visual",
              contentHash: item.image.contentHash,
              imageIndex: item.index,
              source: item.image.source,
            }),
            a.id,
          ],
        );
      }
    });
  } catch (e) {
    await query(
      "UPDATE attachments SET status='failed',error=$2,claim=NULL WHERE id=$1 AND claim=$3",
      [a.id, msg(e), a.claim],
    );
  }
  return true;
}
function msg(e: unknown) {
  return e instanceof Error ? e.message : "任务失败";
}
export async function processRun() {
  const run = await tx(async (q) => {
    await q("SELECT id FROM quota_guard WHERE id=1 FOR UPDATE");
    const running = (
      await q(
        "SELECT count(*)::int n FROM runs WHERE status='running' AND lease_until>now()",
      )
    ).rows[0].n;
    if (running >= Number(process.env.GLOBAL_MODEL_CONCURRENCY || 2))
      return null;
    const r = (
      await q(
        "SELECT * FROM runs WHERE status='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED",
      )
    ).rows[0];
    if (!r) return null;
    const claim = id();
    await q(
      "UPDATE runs SET status='running',stage='preparing',claim=$2,lease_until=now()+interval '40 seconds' WHERE id=$1",
      [r.id, claim],
    );
    await event(q, r.id, "preparing", { message: "正在准备项目和附件上下文" });
    return { ...r, claim };
  });
  if (!run) return false;
  const controller = new AbortController();
  const heartbeat = setInterval(() => {
    void query(
      "UPDATE runs SET lease_until=now()+interval '40 seconds' WHERE id=$1 AND claim=$2 AND status='running' AND lease_until>now()",
      [run.id, run.claim],
    )
      .then((r) => {
        if (!r.rowCount) controller.abort();
      })
      .catch(() => controller.abort());
  }, 10000);
  try {
    const p = (
      await query("SELECT * FROM projects WHERE id=$1", [run.project_id])
    ).rows[0];
    const base = run.base_version
      ? (
          await query("SELECT object_key FROM versions WHERE id=$1", [
            run.base_version,
          ])
        ).rows[0]
      : null;
    const result = await dshWorkflow.execute({
      handler: getArtifactHandler(p.kind),
      project: p,
      input: run.input,
      base: base ? JSON.parse((await get(base.object_key)).toString()) : null,
      signal: controller.signal,
      run: {
        id: run.id,
        claim: run.claim,
        baseVersion: run.base_version,
      },
      transition: async (stage, message) => {
        await tx(async (q) => {
          const updated = await q(
            "UPDATE runs SET stage=$3 WHERE id=$1 AND claim=$2 AND status='running' AND lease_until>now() RETURNING id",
            [run.id, run.claim, stage],
          );
          if (!updated.rows.length) throw Error("任务执行权已失效");
          await event(q, run.id, stage, { message });
        });
      },
    });
    const { artifact, checks } = result;
    const vid = id(),
      key = `versions/${p.id}/${vid}.json`,
      serialized = JSON.stringify(artifact);
    await put(key, serialized, "application/json");
    let native:
      | {
          pptxKey: string;
          previewKeys: string[];
          backgroundKeys: string[];
          slideCount: number;
        }
      | undefined;
    if (result.native) {
      const pptxKey = `versions/${p.id}/${vid}.pptx`,
        previewKeys = result.native.previews.map(
          (_, index) => `native-previews/${p.id}/${vid}/${index}.png`,
        ),
        backgroundKeys = result.native.backgrounds.map(
          (_, index) => `native-backgrounds/${p.id}/${vid}/${index}.png`,
        );
      await Promise.all([
        put(
          pptxKey,
          result.native.pptx,
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ),
        ...result.native.previews.map((bytes, index) =>
          put(previewKeys[index], bytes, "image/png"),
        ),
        ...result.native.backgrounds.map((bytes, index) =>
          put(backgroundKeys[index], bytes, "image/png"),
        ),
      ]);
      native = {
        pptxKey,
        previewKeys,
        backgroundKeys,
        slideCount: result.native.slideCount,
      };
    }
    let sandbox:
      | {
          bundleKey: string;
          entry: string;
          files: string[];
          previewToken: string;
          qaKeys: string[];
        }
      | undefined;
    if (result.sandbox) {
      const bundleKey = `sandbox-bundles/${p.id}/${vid}.zip`,
        previewToken = id();
      const qaKeys = (result.sandbox.qaScreenshots || []).map(
        (_, index) => `sandbox-qa/${p.id}/${vid}/${index}.png`,
      );
      await Promise.all([
        put(bundleKey, result.sandbox.bundle, "application/zip"),
        ...(result.sandbox.qaScreenshots || []).map((bytes, index) =>
          put(qaKeys[index], bytes, "image/png"),
        ),
      ]);
      sandbox = {
        bundleKey,
        entry: result.sandbox.entry,
        files: result.sandbox.files,
        previewToken,
        qaKeys,
      };
    }
    await commitGeneratedVersion(run, p, {
      vid,
      key,
      serialized,
      checks,
      artifact,
      usage: result.usage,
      native,
      sandbox,
    });
  } catch (e) {
    await tx(async (q) => {
      // Match commit/recovery lock order before updating the task and project.
      await q("SELECT id FROM projects WHERE id=$1 FOR UPDATE", [
        run.project_id,
      ]);
      const r = await q(
        "UPDATE runs SET status='failed',error=$3,claim=NULL,updated_at=now() WHERE id=$1 AND claim=$2 AND status='running' RETURNING id",
        [run.id, run.claim, msg(e)],
      );
      if (r.rows.length) {
        await q("UPDATE projects SET active_run=NULL WHERE active_run=$1", [
          run.id,
        ]);
        await event(q, run.id, "failed", { message: msg(e) });
      }
    });
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}
export async function commitGeneratedVersion(
  run: {
    id: string;
    claim: string;
    base_revision: number;
    base_version: string | null;
  },
  p: { id: string },
  candidate: {
    vid: string;
    key: string;
    serialized: string;
    checks: unknown;
    artifact: { title: string };
    usage?: unknown;
    native?: {
      pptxKey: string;
      previewKeys: string[];
      backgroundKeys: string[];
      slideCount: number;
    };
    sandbox?: {
      bundleKey: string;
      entry: string;
      files: string[];
      previewToken: string;
      qaKeys: string[];
    };
  },
) {
  const { vid, key, serialized, checks, artifact, usage, native, sandbox } =
    candidate;
  const validationReport = bindValidationReport(checks, vid);
  return tx(async (q) => {
    const current = (
      await q("SELECT * FROM projects WHERE id=$1 FOR UPDATE", [p.id])
    ).rows[0];
    const live = (
      await q(
        "SELECT * FROM runs WHERE id=$1 AND claim=$2 AND status='running' AND lease_until>now() FOR UPDATE",
        [run.id, run.claim],
      )
    ).rows[0];
    if (!live) throw Error("任务执行权已失效");
    if (
      current.active_run !== run.id ||
      current.revision !== run.base_revision ||
      current.current_version !== run.base_version
    ) {
      await q(
        "UPDATE runs SET status='conflicted',error='基准版本变化，候选产物已保留',claim=NULL WHERE id=$1",
        [run.id],
      );
      await q("UPDATE projects SET active_run=NULL WHERE active_run=$1", [
        run.id,
      ]);
      await event(q, run.id, "conflicted", {
        message: "版本冲突，未覆盖当前版本",
        candidateKey: key,
      });
      return "conflicted" as const;
    }
    await q(
      "INSERT INTO versions(id,project_id,parent_id,run_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        vid,
        p.id,
        run.base_version,
        run.id,
        key,
        hash(serialized),
        JSON.stringify(validationReport),
        artifact.title,
      ],
    );
    await q(
      "UPDATE research_reports SET version_id=$2,updated_at=now() WHERE run_id=$1",
      [run.id, vid],
    );
    if (native)
      await q(
        "UPDATE versions SET native_pptx_key=$2,native_preview_keys=$3,native_background_keys=$4 WHERE id=$1",
        [
          vid,
          native.pptxKey,
          JSON.stringify(native.previewKeys),
          JSON.stringify(native.backgroundKeys),
        ],
      );
    if (sandbox)
      await q(
        "UPDATE versions SET sandbox_bundle_key=$2,sandbox_entry=$3,sandbox_files=$4,preview_token=$5,sandbox_qa_keys=$6 WHERE id=$1",
        [
          vid,
          sandbox.bundleKey,
          sandbox.entry,
          JSON.stringify(sandbox.files),
          sandbox.previewToken,
          JSON.stringify(sandbox.qaKeys),
        ],
      );
    await q(
      "UPDATE projects SET current_version=$2,revision=revision+1,active_run=NULL,title=$3,updated_at=now() WHERE id=$1",
      [p.id, vid, artifact.title],
    );
    await q(
      "UPDATE runs SET status='succeeded',stage='complete',result_version=$2,usage=$3,claim=NULL,updated_at=now() WHERE id=$1",
      [run.id, vid, JSON.stringify(usage ?? null)],
    );
    await q(
      "INSERT INTO messages(id,project_id,role,content,run_id) VALUES($1,$2,$3,$4,$5)",
      [
        id(),
        p.id,
        "assistant",
        "已生成并保存新版本。基础检查通过；请操作预览并检查视觉效果。",
        run.id,
      ],
    );
    await event(q, run.id, "succeeded", {
      message: "版本已保存，可预览",
      versionId: vid,
    });
    return "succeeded" as const;
  });
}
export async function processExport() {
  const job = await tx(async (q) => {
    const j = (
      await q(
        "SELECT * FROM exports WHERE status='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED",
      )
    ).rows[0];
    if (!j) return null;
    const claim = id();
    await q(
      "UPDATE exports SET status='running',revision=revision+1,claim=$2,lease_until=now()+interval '120 seconds' WHERE id=$1",
      [j.id, claim],
    );
    return { ...j, claim };
  });
  if (!job) return false;
  const heartbeat = setInterval(() => {
    void query(
      "UPDATE exports SET lease_until=now()+interval '120 seconds' WHERE id=$1 AND claim=$2 AND status='running' AND lease_until>now()",
      [job.id, job.claim],
    ).catch((e) => console.error("Export heartbeat failure", msg(e)));
  }, 20000);
  try {
    const v = (
      await query("SELECT * FROM versions WHERE id=$1", [job.version_id])
    ).rows[0];
    const a = JSON.parse((await get(v.object_key)).toString());
    if (a.kind !== "slides") throw Error("当前仅开放PPTX导出");
    const adapter = getExportAdapter(job.exporter);
    const exported = await adapter.export({
      id: job.version_id,
      projectId: job.project_id,
      artifact: a,
    });
    const key = `exports/${job.id}/${job.claim}.${adapter.format}`;
    await put(key, exported.bytes, exported.mime);
    await query(
      "UPDATE exports SET status='succeeded',object_key=$3,warnings=$4,claim=NULL,revision=revision+1 WHERE id=$1 AND claim=$2 AND lease_until>now()",
      [job.id, job.claim, key, JSON.stringify(exported.warnings)],
    );
  } catch (e) {
    await query(
      "UPDATE exports SET revision=revision+1,status='failed',error=$3,claim=NULL WHERE id=$1 AND claim=$2",
      [job.id, job.claim, msg(e)],
    );
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}
export function startWorker() {
  // Independent bounded lanes: slow generation must not starve parsing, exports or recovery.
  let stopping = false;
  const active = new Set<Promise<unknown>>();
  const lane = (name: string, task: () => Promise<unknown>) => {
    let busy = false;
    return setInterval(() => {
      if (busy || stopping) return;
      busy = true;
      const work = task()
        .catch((e) => console.error(`${name} worker failure`, msg(e)))
        .finally(() => {
          busy = false;
          active.delete(work);
        });
      active.add(work);
    }, 1000);
  };
  const timers = [
    lane("Recovery", recover),
    lane("Attachment", processAttachment),
    lane("Export", processExport),
    lane("Generation", processRun),
  ];
  return async () => {
    stopping = true;
    timers.forEach(clearInterval);
    await Promise.allSettled([...active]);
  };
}
