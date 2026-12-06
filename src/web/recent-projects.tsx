import React from "react";
export interface RecentProject {
  id: string;
  title: string;
  kind: "web_app" | "slides";
  active_run?: string | null;
  current_version?: string | null;
}
/** Real private projects only: no fabricated community showcase or generated thumbnails. */
export function RecentProjects({
  projects,
  busy,
  onOpen,
}: {
  projects: RecentProject[];
  busy: boolean;
  onOpen: (project: RecentProject) => void;
}) {
  return (
    <section
      className="recent-projects"
      aria-labelledby="recent-projects-title"
    >
      <div className="section-heading">
        <h2 id="recent-projects-title">最近的项目</h2>
        <span>仅当前访客可见</span>
      </div>
      {projects.length === 0 ? (
        <div className="recent-empty">
          <span aria-hidden="true">▧</span>
          <div>
            <strong>从第一个想法开始</strong>
            <p>创建的应用和演示文稿会保存在这里，随时回来继续修改。</p>
          </div>
        </div>
      ) : (
        <div className="recent-grid">
          {projects.slice(0, 6).map((project) => (
            <button
              key={project.id}
              className="recent-card"
              disabled={busy}
              onClick={() => onOpen(project)}
            >
              <div className={"project-cover " + project.kind}>
                <span aria-hidden="true">
                  {project.kind === "slides" ? "▤" : "〈/〉"}
                </span>
                <small>
                  {project.kind === "slides" ? "演示文稿" : "网页 / 游戏"}
                </small>
              </div>
              <div className="project-card-meta">
                <strong>{project.title}</strong>
                <span>
                  {project.active_run
                    ? "任务进行中"
                    : project.current_version
                      ? "已保存版本 · 继续编辑"
                      : "项目已创建 · 继续构建"}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
