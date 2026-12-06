/** Local-only editable table evidence; never opens the running embedded database. */
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
if (process.env.NODE_ENV === "production")
  throw Error("Non-AI fixtures are local only");
process.env.DATA_DIR = await mkdtemp(
  path.join(os.tmpdir(), "forma-table-evidence-"),
);
process.env.DATABASE_URL = "";
process.env.S3_ENDPOINT = "";
const { exportPptx } = await import("../src/pptx.js");
const { closeDb } = await import("../src/db.js");
const { validateArtifact } = await import("../src/validate.js");
const value = {
  kind: "slides",
  schemaVersion: 1,
  title: "非AI · 表格编辑验收",
  theme: {
    name: "Dark",
    background: "#142218",
    foreground: "#F3F5EE",
    accent: "#CDEC9F",
  },
  slides: [
    {
      id: "table",
      layout: "table",
      title: "交付阶段对比",
      body: [],
      secondary: [],
      table: {
        columns: ["阶段", "主要交付", "状态"],
        rows: [
          ["第一期", "网页构建与保存", "待真实验收"],
          ["第二期", "演示文稿与导出", "正在完善"],
        ],
      },
    },
  ],
};
try {
  const { artifact } = await validateArtifact(value);
  if (artifact.kind !== "slides") throw Error("Wrong fixture kind");
  await mkdir(".data/verification", { recursive: true });
  await writeFile(
    ".data/verification/table-fixture.pptx",
    await exportPptx(artifact, "non-ai-fixture"),
  );
  const { THEMES, applyTheme } = await import("../src/themes.js");
  for (const theme of ["forest", "paper", "midnight"] as const) {
    const themed = applyTheme(artifact, theme);
    await validateArtifact(themed);
    await writeFile(
      `.data/verification/theme-${theme}.pptx`,
      await exportPptx(themed, "non-ai-fixture"),
    );
  }
  console.log("Saved explicit non-AI table and three-theme fixtures");
} finally {
  await closeDb();
}
