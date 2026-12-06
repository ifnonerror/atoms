import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, tx, id, hash } from "./db.js";
import { get, put } from "./store.js";
import { Deck, checksFor, type DeckData } from "./schema.js";
import { validateArtifact } from "./validate.js";
import { bindValidationReport } from "./validation-report.js";
import { InputError } from "./config.js";
import { SlideTarget, targetValue } from "./slide-target.js";
import { editNativePptx } from "./dsh/native-pptx.js";

export function registerSlideEditing(
  app: FastifyInstance,
  project: (r: any, pid: string) => Promise<any>,
) {
  app.post("/api/projects/:id/slide-edits", async (req) => {
    const p = await project(req, (req.params as any).id);
    const b = z
      .object({
        baseRevision: z.number().int().min(0),
        baseVersion: z.string().uuid(),
        submissionId: z.string().uuid(),
        deck: Deck,
        nativeImages: z
          .array(
            z.object({
              slideId: z.string().min(1).max(80),
              field: z.string().regex(/^picture\.\d+$/),
              attachmentId: z.string().uuid(),
            }),
          )
          .max(20)
          .default([]),
      })
      .parse(req.body);
    if (p.kind !== "slides") throw new InputError("仅演示文稿支持此操作");
    const baseNative = (
      await query(
        "SELECT native_pptx_key FROM versions WHERE id=$1 AND project_id=$2",
        [b.baseVersion, p.id],
      )
    ).rows[0]?.native_pptx_key;
    if (!baseNative && b.nativeImages.length)
      throw new InputError("当前版本不是原生PPTX，不能替换原生图片");
    let checked;
    try {
      checked = baseNative
        ? { artifact: Deck.parse(b.deck), checks: checksFor(b.deck) }
        : await validateArtifact(b.deck);
    } catch (e) {
      throw new InputError((e as Error).message);
    }
    return tx(async (q) => {
      const current = (
        await q("SELECT * FROM projects WHERE id=$1 FOR UPDATE", [p.id])
      ).rows[0];
      const serialized = JSON.stringify(checked.artifact);
      const persistedHash = hash(
        baseNative
          ? JSON.stringify({
              deck: checked.artifact,
              nativeImages: b.nativeImages,
            })
          : serialized,
      );
      const prior = (
        await q("SELECT * FROM versions WHERE id=$1", [b.submissionId])
      ).rows[0];
      if (prior) {
        if (
          prior.project_id !== p.id ||
          prior.parent_id !== b.baseVersion ||
          prior.hash !== persistedHash
        )
          throw new InputError("保存标识已用于其他内容", 409);
        return { version: prior.id };
      }
      if (current.active_run)
        throw new InputError("AI 任务执行中，请完成后再保存", 409);
      if (
        current.revision !== b.baseRevision ||
        current.current_version !== b.baseVersion
      )
        throw new InputError(
          "版本已变化，草稿未覆盖；请重新打开最新版本并合并修改",
          409,
        );
      const baseRow = (
        await q(
          "SELECT object_key,native_pptx_key FROM versions WHERE id=$1 AND project_id=$2",
          [b.baseVersion, p.id],
        )
      ).rows[0];
      if (!baseRow) throw new InputError("基准版本不存在");
      const base = Deck.parse(
        JSON.parse((await get(baseRow.object_key)).toString()),
      );
      if (JSON.stringify(base) === serialized && !b.nativeImages.length)
        throw new InputError("内容没有变化，无需保存");
      if (baseRow.native_pptx_key) {
        const replacements = [];
        for (const [index, replacement] of b.nativeImages.entries()) {
          const slideIndex = base.slides.findIndex(
            (item) => item.id === replacement.slideId,
          );
          if (slideIndex < 0)
            throw new InputError("所选图片所在页面已不存在");
          const pictureIndex = Number(
            replacement.field.slice(replacement.field.indexOf(".") + 1),
          );
          const attachment = (
            await q(
              "SELECT id,name,mime,object_key FROM attachments WHERE id=$1 AND project_id=$2 AND status='ready' AND mime LIKE 'image/%'",
              [replacement.attachmentId, p.id],
            )
          ).rows[0];
          if (!attachment)
            throw new InputError("替换图片不属于当前项目或尚未就绪");
          replacements.push({
            slideIndex,
            pictureIndex,
            name: String(attachment.name || `replacement-${index + 1}.png`),
            bytes: await get(attachment.object_key),
          });
        }
        const nativeEdit = await editNativePptx(
          await get(baseRow.native_pptx_key),
          base,
          checked.artifact as DeckData,
          process.env.DATA_DIR || ".data",
          replacements,
        );
        const key = `versions/${p.id}/${b.submissionId}.json`,
          pptxKey = `versions/${p.id}/${b.submissionId}.pptx`,
          previewKeys = nativeEdit.native.previews.map(
            (_, index) =>
              `native-previews/${p.id}/${b.submissionId}/${index}.png`,
          ),
          backgroundKeys = nativeEdit.native.backgrounds.map(
            (_, index) =>
              `native-backgrounds/${p.id}/${b.submissionId}/${index}.png`,
          );
        await Promise.all([
          put(key, serialized, "application/json"),
          put(
            pptxKey,
            nativeEdit.native.pptx,
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          ),
          ...nativeEdit.native.previews.map((bytes, index) =>
            put(previewKeys[index], bytes, "image/png"),
          ),
          ...nativeEdit.native.backgrounds.map((bytes, index) =>
            put(backgroundKeys[index], bytes, "image/png"),
          ),
        ]);
        await q(
          "INSERT INTO versions(id,project_id,parent_id,object_key,hash,checks,title,native_pptx_key,native_preview_keys,native_background_keys) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [
            b.submissionId,
            p.id,
            b.baseVersion,
            key,
            persistedHash,
            JSON.stringify(
              bindValidationReport(
                [
                  ...checked.checks,
                  {
                    scope: "原生PPTX结构",
                    status: "passed",
                    detail: "字段修改后的原生PPTX可重新打开并通过包结构检查",
                  },
                  {
                    scope: "页面视觉预览",
                    status: "passed",
                    detail: `已重新渲染${nativeEdit.native.previews.length}页原生预览`,
                  },
                ],
                b.submissionId,
              ),
            ),
            checked.artifact.title,
            pptxKey,
            JSON.stringify(previewKeys),
            JSON.stringify(backgroundKeys),
          ],
        );
        await q(
          "UPDATE projects SET current_version=$2,revision=revision+1,title=$3,updated_at=now() WHERE id=$1",
          [p.id, b.submissionId, checked.artifact.title],
        );
        await q(
          "INSERT INTO messages(id,project_id,role,content) VALUES($1,$2,'assistant',$3)",
          [
            id(),
            p.id,
            b.nativeImages.length
              ? "原生PPTX文字/图片修改已保存为新版本（未调用模型）。"
              : "原生PPTX字段修改已保存为新版本（未调用模型）。",
          ],
        );
        return { version: b.submissionId };
      }
      for (const s of b.deck.slides)
        if (s.imageId && !base.slides.some((x) => x.imageId === s.imageId)) {
          const a = (
            await q(
              "SELECT id FROM attachments WHERE id=$1 AND project_id=$2 AND status='ready' AND mime LIKE 'image/%'",
              [s.imageId, p.id],
            )
          ).rows[0];
          if (!a) throw new InputError("图片不属于当前项目或尚未就绪");
        }
      const key = `versions/${p.id}/${b.submissionId}.json`;
      await put(key, serialized, "application/json");
      await q(
        "INSERT INTO versions(id,project_id,parent_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          b.submissionId,
          p.id,
          b.baseVersion,
          key,
          hash(serialized),
          JSON.stringify(bindValidationReport(checked.checks, b.submissionId)),
          b.deck.title,
        ],
      );
      await q(
        "UPDATE projects SET current_version=$2,revision=revision+1,title=$3,updated_at=now() WHERE id=$1",
        [p.id, b.submissionId, b.deck.title],
      );
      await q(
        "INSERT INTO messages(id,project_id,role,content) VALUES($1,$2,'assistant',$3)",
        [id(), p.id, "手动编辑已保存为新版本（未调用模型）。"],
      );
      return { version: b.submissionId };
    });
  });
  app.post("/api/projects/:id/slide-comments", async (req) => {
    const p = await project(req, (req.params as any).id);
    const b = z
      .object({
        id: z.string().uuid(),
        versionId: z.string().uuid(),
        target: SlideTarget,
        quote: z.string().max(4000),
        content: z.string().trim().min(1).max(2000),
      })
      .parse(req.body);
    if (p.kind !== "slides") throw new InputError("仅演示文稿支持评论");
    return tx(async (q) => {
      const locked = (
        await q("SELECT current_version FROM projects WHERE id=$1 FOR UPDATE", [
          p.id,
        ])
      ).rows[0];
      const prior = (
        await q("SELECT * FROM slide_comments WHERE id=$1", [b.id])
      ).rows[0];
      if (prior) {
        if (
          prior.project_id !== p.id ||
          prior.version_id !== b.versionId ||
          prior.target.slideId !== b.target.slideId ||
          prior.target.field !== b.target.field ||
          prior.quote !== b.quote ||
          prior.content !== b.content
        )
          throw new InputError("评论标识已用于其他内容", 409);
        return prior;
      }
      if (locked.current_version !== b.versionId)
        throw new InputError("版本已变化，请刷新后重新定位评论", 409);
      const row = (
        await q(
          "SELECT object_key FROM versions WHERE id=$1 AND project_id=$2",
          [b.versionId, p.id],
        )
      ).rows[0];
      if (!row) throw new InputError("评论版本不存在");
      try {
        const value = targetValue(
          Deck.parse(JSON.parse((await get(row.object_key)).toString())),
          b.target,
        );
        if (b.quote && !value.includes(b.quote))
          throw Error("引用文字不属于选中内容，请重新选择");
      } catch (e) {
        throw new InputError((e as Error).message);
      }
      const count = (
        await q(
          "SELECT count(*)::int n FROM slide_comments WHERE project_id=$1",
          [p.id],
        )
      ).rows[0].n;
      if (count >= 200) throw new InputError("每个项目最多200条评论");
      return (
        await q(
          "INSERT INTO slide_comments(id,project_id,version_id,target,quote,content) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
          [
            b.id,
            p.id,
            b.versionId,
            JSON.stringify(b.target),
            b.quote,
            b.content,
          ],
        )
      ).rows[0];
    });
  });
  app.patch("/api/projects/:id/slide-comments/:commentId", async (req) => {
    const p = await project(req, (req.params as any).id);
    const b = z.object({ resolved: z.boolean() }).parse(req.body);
    const row = (
      await query(
        "UPDATE slide_comments SET resolved=$3 WHERE id=$1 AND project_id=$2 RETURNING *",
        [(req.params as any).commentId, p.id, b.resolved],
      )
    ).rows[0];
    if (!row) throw new InputError("评论不存在", 404);
    return row;
  });
}
