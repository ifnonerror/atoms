import { tx } from "./db.js";
import { listObjects, deleteObject } from "./store.js";
const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const versionPattern = new RegExp(
  "^versions/(" + uuid + ")/(" + uuid + ")\\.json$",
);
const nativePptxPattern = new RegExp(
  "^versions/(" + uuid + ")/(" + uuid + ")\\.pptx$",
);
const nativePreviewPattern = new RegExp(
  "^native-previews/(" + uuid + ")/(" + uuid + ")/[0-9]+\\.png$",
);
const sandboxBundlePattern = new RegExp(
  "^sandbox-bundles/(" + uuid + ")/(" + uuid + ")\\.zip$",
);
const sandboxQaPattern = new RegExp(
  "^sandbox-qa/(" + uuid + ")/(" + uuid + ")/[0-9]+\\.png$",
);
const attachmentPattern = new RegExp(
  "^attachments/(" + uuid + ")/(" + uuid + ")$",
);
const assetPattern = new RegExp(
  "^attachment-assets/(" +
    uuid +
    ")/(" +
    uuid +
    ")/(" +
    uuid +
    ")/[0-9]+\\.png$",
);
const exportPattern = new RegExp(
  "^exports/(" + uuid + ")/(" + uuid + ")\\.pptx$",
);
export function objectIdentity(
  key: string,
): { projectId?: string; exportId?: string } | null {
  const version = versionPattern.exec(key),
    nativePptx = nativePptxPattern.exec(key),
    nativePreview = nativePreviewPattern.exec(key),
    sandboxBundle = sandboxBundlePattern.exec(key),
    sandboxQa = sandboxQaPattern.exec(key),
    attachment = attachmentPattern.exec(key),
    asset = assetPattern.exec(key),
    exp = exportPattern.exec(key);
  if (
    version ||
    nativePptx ||
    nativePreview ||
    sandboxBundle ||
    sandboxQa ||
    attachment ||
    asset
  )
    return {
      projectId: (
        version ||
        nativePptx ||
        nativePreview ||
        sandboxBundle ||
        sandboxQa ||
        attachment ||
        asset
      )![1],
    };
  return exp ? { exportId: exp[1] } : null;
}
/** Explicit operator maintenance, never an unauthenticated HTTP route.
 * DB locks span the reference decision and deletion. Random immutable keys are not reused.
 * Unknown namespaces and conflict candidates are retained, never guessed safe.
 */
export async function collectOrphans(
  options: {
    apply?: boolean;
    graceHours?: number;
    limit?: number;
    now?: Date;
  } = {},
) {
  const hours = options.graceHours ?? 24,
    limit = options.limit ?? 1000;
  if (
    !Number.isFinite(hours) ||
    hours < 24 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 10000
  )
    throw Error("清理至少保留24小时，每批1–10000个候选对象");
  const cutoff = (options.now ?? new Date()).getTime() - hours * 3600000;
  const result = {
    examined: 0,
    eligible: 0,
    deleted: 0,
    retained: 0,
    limited: false,
  };
  for await (const object of listObjects()) {
    if (
      !Number.isFinite(object.modifiedAt.getTime()) ||
      object.modifiedAt.getTime() > cutoff
    )
      continue;
    const identity = objectIdentity(object.key);
    if (!identity) {
      result.retained++;
      continue;
    }
    if (result.examined >= limit) {
      result.limited = true;
      break;
    }
    result.examined++;
    await tx(async (q) => {
      let projectId = identity.projectId;
      if (identity.exportId)
        projectId = (
          await q("SELECT project_id FROM exports WHERE id=$1", [
            identity.exportId,
          ])
        ).rows[0]?.project_id;
      if (projectId) {
        const p = (
          await q("SELECT active_run FROM projects WHERE id=$1 FOR UPDATE", [
            projectId,
          ])
        ).rows[0];
        if (p?.active_run) {
          result.retained++;
          return;
        }
        // Lock the independent lanes, whose ready/succeeded transition publishes object references.
        const attachments = (
          await q(
            "SELECT status FROM attachments WHERE project_id=$1 FOR UPDATE",
            [projectId],
          )
        ).rows;
        const exports = (
          await q("SELECT status FROM exports WHERE project_id=$1 FOR UPDATE", [
            projectId,
          ])
        ).rows;
        if (
          attachments.some((a) =>
            ["uploaded", "processing"].includes(a.status),
          ) ||
          exports.some((e) => ["queued", "running"].includes(e.status))
        ) {
          result.retained++;
          return;
        }
      }
      const referenced =
        (
          await q(
            "SELECT 1 FROM versions WHERE object_key=$1 OR native_pptx_key=$1 OR sandbox_bundle_key=$1 OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(native_preview_keys,'[]'::jsonb)) value WHERE value=$1) OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(native_background_keys,'[]'::jsonb)) value WHERE value=$1) OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(sandbox_qa_keys,'[]'::jsonb)) value WHERE value=$1) UNION ALL SELECT 1 FROM attachments WHERE object_key=$1 OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(normalized->'images','[]'::jsonb)) image WHERE image->>'objectKey'=$1) UNION ALL SELECT 1 FROM exports WHERE object_key=$1 UNION ALL SELECT 1 FROM events WHERE payload->>'candidateKey'=$1 LIMIT 1",
            [object.key],
          )
        ).rows.length > 0;
      if (referenced) {
        result.retained++;
        return;
      }
      result.eligible++;
      if (options.apply) {
        await deleteObject(object.key);
        result.deleted++;
      }
    });
  }
  return result;
}
