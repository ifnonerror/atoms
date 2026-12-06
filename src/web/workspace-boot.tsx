import React from "react";

/** No empty-state or configuration claims until the initial snapshot is known. */
export function WorkspaceBoot({
  error,
  onRetry,
}: {
  error?: string;
  onRetry: () => void;
}) {
  return (
    <main className="workspace-boot" aria-busy={!error}>
      <section role={error ? "alert" : "status"} aria-live="polite">
        <span className="mini-mark" aria-hidden="true">
          f
        </span>
        <h1>{error ? "暂时无法打开工作空间" : "正在打开工作空间"}</h1>
        <p>
          {error
            ? "尚未确认项目和模型状态，不代表项目已丢失。请检查连接后重试。"
            : "正在确认访客身份、项目和模型状态，请稍候。"}
        </p>
        {error && (
          <>
            <p className="boot-detail">{error}</p>
            <button onClick={onRetry}>重新连接</button>
          </>
        )}
      </section>
    </main>
  );
}

export async function loadWorkspace(
  request: (route: string, method?: string, body?: unknown) => Promise<any>,
  projectId: string | null,
) {
  await request("/session", "POST", {});
  const config = await request("/config");
  const projects = await request("/projects");
  const current = projectId
    ? await request("/projects/" + encodeURIComponent(projectId))
    : null;
  return { config, projects, current };
}
