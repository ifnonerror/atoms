import React from "react";

export type WorkspaceMode = "create" | "deep_research";

export function ResearchModeSwitch({
  mode,
  onChange,
  disabled,
}: {
  mode: WorkspaceMode;
  onChange: (mode: WorkspaceMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="workflow-mode-switch" role="group" aria-label="工作模式">
      <button
        type="button"
        aria-pressed={mode === "create"}
        disabled={disabled}
        onClick={() => onChange("create")}
      >
        快速创作
      </button>
      <button
        type="button"
        aria-pressed={mode === "deep_research"}
        disabled={disabled}
        title="先联网检索公开来源，再把带编号的证据交给生成流程"
        onClick={() => onChange("deep_research")}
      >
        ⊕ 深度研究
      </button>
    </div>
  );
}

export function ResearchDepthPicker({
  value,
  onChange,
  disabled,
}: {
  value: number;
  onChange: (sources: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="research-depth" role="group" aria-label="研究深度">
      <span>研究深度</span>
      {[
        [4, "快速"],
        [6, "标准"],
        [10, "深入"],
      ].map(([sources, label]) => (
        <button
          key={sources}
          type="button"
          aria-pressed={value === sources}
          disabled={disabled}
          onClick={() => onChange(Number(sources))}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function safeHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

export function ResearchPanel({ research }: { research: any }) {
  if (!research) {
    return (
      <div className="research-empty">
        <span>⊕</span>
        <h2>还没有研究记录</h2>
        <p>
          在输入框下方启用“深度研究”。宿主会先检索公开来源、抓取正文并保存证据，再开始制作。
        </p>
      </div>
    );
  }
  const sources = Array.isArray(research.sources) ? research.sources : [];
  const stats = research.stats || {};
  const warnings = Array.isArray(research.warnings) ? research.warnings : [];
  return (
    <div className="research-panel">
      <header>
        <div>
          <small>深度研究证据</small>
          <h2>{research.question}</h2>
        </div>
        <span className={"research-state " + research.status}>
          {research.status === "complete" ? "正文已核验" : "部分仅摘要"}
        </span>
      </header>
      <dl className="research-stats">
        <div>
          <dt>检索词</dt>
          <dd>{stats.queries ?? research.queries?.length ?? 0}</dd>
        </div>
        <div>
          <dt>可引用来源</dt>
          <dd>{sources.length}</dd>
        </div>
        <div>
          <dt>抓取正文</dt>
          <dd>{stats.fetchedSources ?? 0}</dd>
        </div>
        <div>
          <dt>证据摘录</dt>
          <dd>{stats.evidenceItems ?? 0}</dd>
        </div>
      </dl>
      <section className="research-queries" aria-label="研究检索词">
        {(research.queries || []).map((item: string) => (
          <span key={item}>{item}</span>
        ))}
      </section>
      {warnings.length > 0 && (
        <aside className="research-warnings" role="status">
          <b>需要注意</b>
          {warnings.map((warning: string) => (
            <p key={warning}>{warning}</p>
          ))}
        </aside>
      )}
      <section className="research-sources" aria-label="研究来源">
        <div className="research-section-title">
          <h3>来源与证据</h3>
          <p>生成内容中的 [S1]、[S2] 对应下列来源。</p>
        </div>
        {sources.map((source: any) => {
          const href = safeHttpUrl(source.url);
          return (
            <article key={source.id}>
              <div className="research-source-heading">
                <b>[{source.id}]</b>
                <div>
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer">
                      {source.title}
                    </a>
                  ) : (
                    source.title
                  )}
                  <small>
                    {source.domain}
                    {source.publishedAt
                      ? ` · ${new Date(source.publishedAt).toLocaleDateString()}`
                      : ""}
                    {source.fetched ? " · 已抓取正文" : " · 仅搜索摘要"}
                  </small>
                </div>
              </div>
              <ul>
                {(source.evidence || []).map(
                  (evidence: string, index: number) => (
                    <li key={`${source.id}:${index}`}>{evidence}</li>
                  ),
                )}
              </ul>
            </article>
          );
        })}
      </section>
    </div>
  );
}
