import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptanceReportFilename,
  buildAcceptanceReport,
} from "../src/web/acceptance-report.js";

test("acceptance report summarizes checks and blocks a clean decision on failure", () => {
  const project = {
    id: "project-1",
    title: "测试项目",
    kind: "web_app",
    current_version: "12345678-aaaa-bbbb-cccc-ddddeeeeffff",
    versions: [{ created_at: "2026-12-07T00:00:00.000Z" }],
    checks: [
      { scope: "结构检查", status: "passed", detail: "通过" },
      { scope: "浏览器运行", status: "failed", detail: "脚本错误 | 需要修复" },
      { scope: "视觉检查", status: "not_run", detail: "未执行" },
    ],
    artifact: {
      sandboxFiles: ["index.html", "app.js"],
      sandboxPreviewUrl: "https://preview.example/sandbox/token/index.html",
      qaImageUrls: ["/desktop.png"],
    },
  };
  const report = buildAcceptanceReport(
    project,
    new Date("2026-12-07T01:00:00.000Z"),
  );
  assert.equal(report.failed, 1);
  assert.match(report.decision, /需要修复/);
  assert.match(report.markdown, /12345678-aaaa-bbbb-cccc-ddddeeeeffff/);
  assert.match(report.markdown, /脚本错误 \\\| 需要修复/);
  assert.match(report.markdown, /浏览器验收截图：1 张/);
  assert.equal(
    acceptanceReportFilename(project),
    "forma-acceptance-12345678.md",
  );
});

test("acceptance report includes versioned research sources and slide evidence", () => {
  const result = buildAcceptanceReport({
    id: "project-2",
    title: "研究汇报",
    kind: "slides",
    current_version: "abcdef12-1111-2222-3333-444455556666",
    checks: [
      { scope: "结构检查", status: "passed", detail: "通过" },
      { scope: "视觉检查", status: "not_run", detail: "待人工检查" },
    ],
    artifact: {
      slides: [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
      nativePreviewUrls: ["/0.png", "/1.png", "/2.png"],
    },
    research: {
      status: "partial",
      stats: { fetchedSources: 1 },
      sources: [
        {
          title: "Official source",
          url: "https://example.com/source",
        },
      ],
    },
  });
  assert.equal(result.passed, 1);
  assert.equal(result.notRun, 1);
  assert.match(result.decision, /可归档/);
  assert.match(result.markdown, /幻灯片页数：3/);
  assert.match(result.markdown, /PPTX 页面预览：3 页/);
  assert.match(result.markdown, /Official source/);
  assert.match(result.markdown, /研究状态：partial/);
});
