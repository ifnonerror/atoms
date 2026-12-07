type Check = {
  scope?: string;
  status?: string;
  detail?: string;
  time?: string;
  versionId?: string;
};

export function acceptanceReportFilename(project: any) {
  const version = String(project?.current_version || "unknown");
  return `forma-acceptance-${version.slice(0, 8)}.md`;
}

export function buildAcceptanceReport(project: any, now = new Date()) {
  const checks: Check[] = Array.isArray(project?.checks) ? project.checks : [];
  const passed = checks.filter((check) => check.status === "passed").length;
  const failed = checks.filter((check) => check.status === "failed").length;
  const notRun = checks.filter((check) => check.status === "not_run").length;
  const decision =
    failed > 0
      ? "需要修复"
      : checks.length > 0
        ? "可归档，仍需人工判断视觉与事实质量"
        : "尚未执行可记录的验收检查";
  const artifact = project?.artifact || {};
  const research = project?.research;
  const kind = project?.kind === "slides" ? "演示文稿" : "网页 / 游戏";
  const title = String(project?.title || "未命名项目").replace(/\s+/g, " ");
  const version = String(project?.current_version || "未生成");
  const lines = [
    "# Forma 交付验收报告",
    "",
    `生成时间：${now.toISOString()}`,
    `项目名称：${title}`,
    `项目类型：${kind}`,
    `项目 ID：${String(project?.id || "未知")}`,
    `版本 ID：${version}`,
    "",
    "## 验收结论",
    "",
    `- 结论：${decision}`,
    `- 通过：${passed}`,
    `- 失败：${failed}`,
    `- 未执行：${notRun}`,
    "",
    "该结论来自已记录的结构检查、内容检查、浏览器运行或 PPTX 预览结果，" +
      "不等于对事实准确性、视觉审美或目标 Office 软件兼容性的独立认证。",
    "",
    "## 检查明细",
    "",
    "| 检查项 | 状态 | 说明 | 记录时间 |",
    "| --- | --- | --- | --- |",
    ...(checks.length
      ? checks.map((check) => {
          const status =
            check.status === "passed"
              ? "通过"
              : check.status === "failed"
                ? "失败"
                : "未执行";
          return `| ${escapeCell(check.scope || "未命名检查")} | ${status} | ${escapeCell(check.detail || "")} | ${escapeCell(check.time || "")} |`;
        })
      : ["| 无 | 未执行 | 当前版本没有检查记录 | |"]),
    "",
    "## 产物与证据",
    "",
    `- 当前版本：${version}`,
    `- 版本创建时间：${String(project?.versions?.[0]?.created_at || "未知")}`,
  ];

  if (project?.kind === "slides") {
    lines.push(
      `- 幻灯片页数：${Number(artifact.slides?.length || 0)}`,
      `- PPTX 页面预览：${Number(artifact.nativePreviewUrls?.length || 0)} 页`,
      "- PPTX 导出：当前版本可通过项目界面的“导出 PPTX”直接下载",
    );
  } else {
    lines.push(
      `- 生成文件：${Number(artifact.sandboxFiles?.length || 0)} 个`,
      `- 隔离预览：${artifact.sandboxPreviewUrl || "未生成"}`,
      `- 浏览器验收截图：${Number(artifact.qaImageUrls?.length || 0)} 张`,
      "- 数据持久化边界：生成应用只能通过项目绑定的 window.projectData 读写数据",
    );
  }

  lines.push("", "## 深度研究证据", "");
  if (research?.sources?.length) {
    lines.push(
      `- 研究状态：${research.status || "未知"}`,
      `- 可引用来源：${research.sources.length} 个`,
      `- 已抓取正文：${Number(research.stats?.fetchedSources || 0)} 个`,
      "",
      ...research.sources.map(
        (source: any, index: number) =>
          `${index + 1}. ${source.title || "未命名来源"} - ${source.url || "无链接"}`,
      ),
    );
  } else {
    lines.push("当前版本未使用 Deep Research。");
  }

  lines.push(
    "",
    "## 已知边界",
    "",
    "- 自动检查不能替代专业视觉评审、事实核验或目标 Office 软件打开测试。",
    "- 当前演示部署依赖运行中的应用服务和固定公网地址。",
    "- 报告只对上方版本 ID 负责；后续修改会生成新版本。",
    "",
  );
  return { markdown: lines.join("\n"), passed, failed, notRun, decision };
}

function escapeCell(value: string) {
  return String(value).replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}
