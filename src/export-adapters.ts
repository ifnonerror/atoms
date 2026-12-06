import { Artifact, type ArtifactData } from "./schema.js";
import { PPTX_EXPORTER } from "./export-config.js";
import { exportPptx } from "./pptx.js";
export interface ExportAdapter {
  readonly id: string;
  readonly format: string;
  readonly kind: ArtifactData["kind"];
  export(version: {
    id: string;
    projectId: string;
    artifact: ArtifactData;
  }): Promise<{ bytes: Buffer; mime: string; warnings: readonly string[] }>;
}
export const pptxAdapter: ExportAdapter = {
  id: PPTX_EXPORTER,
  format: "pptx",
  kind: "slides",
  async export(version) {
    const artifact = Artifact.parse(version.artifact);
    if (artifact.kind !== "slides") throw Error("PPTX导出只支持演示文稿");
    if (!version.id || !version.projectId)
      throw Error("导出必须固定项目和版本");
    return {
      bytes: await exportPptx(artifact, version.projectId),
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      warnings: [
        "文字和基础形状可编辑；字体渲染可能与网页预览不同，请在目标Office软件检查。",
      ],
    };
  },
};
export function getExportAdapter(id: string): ExportAdapter {
  if (id !== pptxAdapter.id)
    throw Error("导出器版本未实现，请重新创建导出任务");
  return pptxAdapter;
}
