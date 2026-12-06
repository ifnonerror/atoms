const ACTIVE_STATUSES = new Set(["queued", "running"]);

/** Prefer the latest run status over a potentially stale project pointer. */
export function activeRunId(project: any): string | null {
  const run = project?.run;
  if (run?.status && !ACTIVE_STATUSES.has(String(run.status))) return null;
  if (run?.id && ACTIVE_STATUSES.has(String(run.status))) return String(run.id);
  return project?.active_run ? String(project.active_run) : null;
}

export function projectSaveLabel(project: any, running: string | null) {
  if (running) return "任务进行中";
  if (project?.current_version) return "✓ 项目已保存";
  if (project?.run?.status === "failed") return "任务失败";
  return "尚未生成版本";
}
