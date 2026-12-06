import React, { useEffect, useRef, useState } from "react";
import { requestApi as api } from "./api.js";

export function CodePanel({
  project,
  onRefresh,
  onError,
}: {
  project: any;
  onRefresh: () => Promise<unknown>;
  onError: (message: string) => void;
}) {
  const files: string[] = project.artifact?.sandboxFiles || [];
  const initial =
    files.find((name) => name === "index.html") || files[0] || "";
  const [selected, setSelected] = useState(initial);
  const [content, setContent] = useState("");
  const [original, setOriginal] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const identity = useRef<{ signature: string; id: string } | null>(null);
  const dirty = content !== original;

  const load = async (name = selected) => {
    if (!name) return;
    setLoading(true);
    onError("");
    setNotice("");
    try {
      const result = await api(
        `/versions/${project.current_version}/files?path=${encodeURIComponent(name)}`,
      );
      setSelected(result.path);
      setContent(result.content);
      setOriginal(result.content);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(initial);
    // The parent remounts this panel by current version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.current_version]);

  const save = async () => {
    if (!dirty || saving) return;
    const signature = JSON.stringify({
      version: project.current_version,
      path: selected,
      content,
    });
    if (identity.current?.signature !== signature)
      identity.current = { signature, id: crypto.randomUUID() };
    setSaving(true);
    onError("");
    setNotice("");
    try {
      await api(`/projects/${project.id}/web-edits`, "POST", {
        baseRevision: project.revision,
        baseVersion: project.current_version,
        submissionId: identity.current.id,
        path: selected,
        content,
      });
      setOriginal(content);
      setNotice("修改已通过浏览器检查并保存为新的不可变版本。");
      await onRefresh();
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="code-panel">
      <header className="code-panel-toolbar">
        <div>
          <strong>版本源码</strong>
          <small>
            {files.length} 个文件 · 版本 {project.current_version.slice(0, 8)}
          </small>
        </div>
        <div>
          <a
            className="button-link"
            href={`/api/versions/${project.current_version}/source`}
          >
            下载源码 ZIP ↓
          </a>
          <button
            disabled={loading || !selected}
            onClick={() => void load(selected)}
          >
            重新读取
          </button>
          <button disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? "正在检查并保存…" : "保存为新版本"}
          </button>
        </div>
      </header>
      {notice && (
        <p className="code-panel-notice" role="status">
          {notice}
        </p>
      )}
      <div className="code-panel-body">
        <nav aria-label="源码文件列表">
          {files.map((name) => (
            <button
              key={name}
              className={selected === name ? "selected" : ""}
              aria-current={selected === name ? "page" : undefined}
              disabled={saving || (dirty && selected !== name)}
              title={
                dirty && selected !== name
                  ? "请先保存或放弃当前文件修改"
                  : name
              }
              onClick={() => void load(name)}
            >
              {name}
            </button>
          ))}
        </nav>
        <section>
          <div className="code-file-heading">
            <span>{selected || "未选择文件"}</span>
            <span>{dirty ? "未保存修改" : "当前版本"}</span>
          </div>
          {loading ? (
            <p role="status">正在读取源码…</p>
          ) : (
            <textarea
              aria-label={`编辑 ${selected || "源码文件"}`}
              autoComplete="off"
              spellCheck={false}
              value={content}
              disabled={saving}
              onChange={(event) => setContent(event.target.value)}
            />
          )}
          <p>
            保存前宿主会重新打包并运行真实浏览器、刷新恢复和移动端检查；失败不会覆盖当前版本。
          </p>
        </section>
      </div>
    </div>
  );
}
