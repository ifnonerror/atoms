import React, { useEffect, useRef, useState } from "react";
import { MAX_SLIDE_COUNT } from "../limits.js";
import { Deck, type DeckData } from "../schema.js";
import { checkDeckLayout } from "../layout.js";
import { targetValue, type SlideTargetData } from "../slide-target.js";
import { requestApi as api } from "./api.js";
import { SlidesPreview } from "./slides-preview.js";

type Comment = {
  id: string;
  version_id: string;
  target: SlideTargetData;
  quote: string;
  content: string;
  resolved: boolean;
};
export function fieldLabel(field: string) {
  if (field === "title") return "页面标题";
  if (field === "notes") return "演讲者备注";
  if (field === "imageId") return "页面图片";
  if (field === "body") return "正文";
  if (field === "secondary") return "右栏正文";
  const item = /^(body|secondary)\.(\d+)$/.exec(field);
  if (item)
    return `${item[1] === "body" ? "正文" : "右栏正文"}第 ${Number(item[2]) + 1} 项`;
  const column = /^table\.columns\.(\d+)$/.exec(field);
  if (column) return `表格第 ${Number(column[1]) + 1} 列标题`;
  const cell = /^table\.rows\.(\d+)\.(\d+)$/.exec(field);
  return cell
    ? `表格第 ${Number(cell[1]) + 1} 行第 ${Number(cell[2]) + 1} 列`
    : "选中内容";
}
export function draftKey(pid: string, version: string) {
  return `forma.slide-draft.${pid}.${version}`;
}
export function editField(
  deck: DeckData,
  index: number,
  field: string,
  value: string,
): DeckData {
  const next = structuredClone(deck);
  let target: any = next.slides[index];
  const keys = field.split(".");
  for (const key of keys.slice(0, -1)) target = target[key];
  target[keys.at(-1)!] = ["body", "secondary"].includes(field)
    ? value
      ? value.split("\n")
      : []
    : value;
  return next;
}
export function SlidesEditor({
  project,
  index,
  onIndexChange,
  blocked,
  onRefresh,
  onDirty,
}: {
  project: any;
  index: number;
  onIndexChange: (i: number) => void;
  blocked: boolean;
  onRefresh: () => Promise<unknown>;
  onDirty: (dirty: boolean) => void;
}) {
  const base: DeckData = project.artifact;
  const nativePreview = Boolean(
    (project.artifact as any)?.nativePreviewUrls?.length,
  );
  const key = draftKey(project.id, project.current_version);
  const [draft, setDraft] = useState<DeckData>(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved ? Deck.parse(JSON.parse(saved)) : base;
    } catch {
      return base;
    }
  });
  const [panel, setPanel] = useState(
      () => JSON.stringify(draft) !== JSON.stringify(base),
    ),
    [field, setField] = useState("title"),
    [quote, setQuote] = useState("");
  const [comment, setComment] = useState(""),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const saveIdentity = useRef<{ signature: string; id: string } | null>(null);
  const commentIdentity = useRef<{ signature: string; id: string } | null>(
    null,
  );
  const runIdentity = useRef<{ signature: string; id: string } | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const safe = Math.min(index, draft.slides.length - 1);
  const slide = draft.slides[safe];
  const comments: Comment[] = project.comments || [];
  const locked = blocked || pending;
  useEffect(() => {
    onDirty(dirty);
    try {
      if (dirty) localStorage.setItem(key, JSON.stringify(draft));
      else localStorage.removeItem(key);
    } catch {
      setError("本机草稿暂存失败，请保持页面打开并保存新版本。");
    }
    const before = (event: BeforeUnloadEvent) => {
      if (dirty) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => {
      window.removeEventListener("beforeunload", before);
      onDirty(false);
    };
  }, [draft, dirty, key, onDirty]);
  const change = (name: string, value: string) => {
    setDraft(editField(draft, safe, name, value));
    setNotice("");
  };
  const perform = async (action: () => Promise<void>) => {
    setPending(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  };
  const save = () =>
    perform(async () => {
      Deck.parse(draft);
      if (!nativePreview) checkDeckLayout(draft);
      const signature = JSON.stringify(draft);
      if (saveIdentity.current?.signature !== signature)
        saveIdentity.current = { signature, id: crypto.randomUUID() };
      await api(`/projects/${project.id}/slide-edits`, "POST", {
        baseRevision: project.revision,
        baseVersion: project.current_version,
        submissionId: saveIdentity.current.id,
        deck: draft,
      });
      localStorage.removeItem(key);
      onDirty(false);
      await onRefresh();
    });
  const addComment = () =>
    perform(async () => {
      const target = { slideId: slide.id, field };
      const original = targetValue(base, target);
      const input = {
        versionId: project.current_version,
        target,
        quote: (quote || original).slice(0, 4000),
        content: comment.trim(),
      };
      const signature = JSON.stringify(input);
      if (commentIdentity.current?.signature !== signature)
        commentIdentity.current = { signature, id: crypto.randomUUID() };
      await api(`/projects/${project.id}/slide-comments`, "POST", {
        ...input,
        id: commentIdentity.current.id,
      });
      setComment("");
      setQuote("");
      setNotice("评论已保存，可选择后交给 AI 修改。");
      await onRefresh();
    });
  const applyComments = () =>
    perform(async () => {
      const input = {
        prompt: "请按选中的内容评论定向修改演示文稿，未涉及内容保持不变。",
        attachments: [],
        baseRevision: project.revision,
        commentIds: chosen,
      };
      const signature = JSON.stringify(input);
      if (runIdentity.current?.signature !== signature)
        runIdentity.current = { signature, id: crypto.randomUUID() };
      await api(`/projects/${project.id}/runs`, "POST", {
        ...input,
        idempotencyKey: runIdentity.current.id,
      });
      setChosen([]);
      setNotice("AI 修改任务已提交。完成后请检查新版本，再确认评论已解决。");
      await onRefresh();
    });
  const pageAction = (action: string) => {
    const next = structuredClone(draft);
    if (action === "delete") {
      if (!confirm("删除当前页？保存为新版本前可以放弃，旧版本仍可恢复。"))
        return;
      next.slides.splice(safe, 1);
      onIndexChange(Math.max(0, safe - 1));
    } else if (action === "copy" || action === "add") {
      next.slides.splice(
        safe + 1,
        0,
        action === "copy"
          ? { ...structuredClone(slide), id: crypto.randomUUID() }
          : {
              id: crypto.randomUUID(),
              title: "新页面",
              layout: "bullets",
              body: ["请输入内容"],
              secondary: [],
            },
      );
      onIndexChange(safe + 1);
    } else {
      const to = safe + (action === "up" ? -1 : 1);
      [next.slides[safe], next.slides[to]] = [
        next.slides[to],
        next.slides[safe],
      ];
      onIndexChange(to);
    }
    setDraft(next);
    setField("title");
    setQuote("");
  };
  let layoutError = "";
  if (!nativePreview) {
    try {
      checkDeckLayout(draft);
    } catch (e) {
      layoutError = (e as Error).message;
    }
  }
  return (
    <div className="slide-editor">
      <div className="slide-editor-toolbar">
        <button aria-expanded={panel} onClick={() => setPanel(!panel)}>
          {panel ? "收起编辑与评论" : "编辑与评论"}
        </button>
        <span role="status">
          {dirty ? "未保存草稿 · 仅暂存于此浏览器" : "当前版本已保存"}
        </span>
        {dirty && (
          <>
            <button
              disabled={locked}
              onClick={() => {
                if (confirm("放弃未保存的修改？")) {
                  setDraft(base);
                  setNotice("");
                }
              }}
            >
              放弃修改
            </button>
            <button
              disabled={locked || !!layoutError}
              onClick={() => void save()}
            >
              {pending ? "正在保存…" : "保存新版本"}
            </button>
          </>
        )}
      </div>
      {layoutError && (
        <p role="alert" className="slide-edit-alert">
          {layoutError}。请缩短文字或拆成多页，再保存。
        </p>
      )}
      {error && (
        <p role="alert" className="slide-edit-alert">
          {error}
        </p>
      )}
      {pending && (
        <p role="status" className="slide-edit-notice">
          正在保存或提交，请稍候…
        </p>
      )}
      {notice && (
        <p role="status" className="slide-edit-notice">
          {notice}
        </p>
      )}
      <SlidesPreview
        deck={draft}
        version={project.current_version}
        index={safe}
        onIndexChange={(i) => {
          onIndexChange(i);
          setField("title");
          setQuote("");
        }}
        onTarget={
          panel
            ? (name, selected) => {
                setField(name);
                setQuote(selected);
              }
            : undefined
        }
      />
      {panel && (
        <section className="slide-edit-panel" aria-label="幻灯片内容编辑与评论">
          <h3>第 {safe + 1} 页 · 直接编辑</h3>
          <p>
            点击幻灯片内容定位，或在下方编辑。手动修改不调用
            AI；换行表示一个新要点。
          </p>
          {nativePreview && (
            <p>
              当前是原生PPTX：文字和备注可直接修改；页面增删、排序和版式变更请提交给
              AI 处理。
            </p>
          )}
          <fieldset disabled={locked}>
            <label>
              页面标题
              <input
                name="slide-title"
                autoComplete="off"
                value={slide.title}
                maxLength={160}
                onFocus={() => {
                  setField("title");
                  setQuote("");
                }}
                onChange={(e) => change("title", e.target.value)}
              />
            </label>
            {slide.layout !== "table" && (
              <label>
                正文（每行一个要点）
                <textarea
                  name="slide-body"
                  autoComplete="off"
                  value={slide.body.join("\n")}
                  onFocus={() => {
                    setField("body");
                    setQuote("");
                  }}
                  onChange={(e) => change("body", e.target.value)}
                />
              </label>
            )}
            {slide.layout === "two-column" && (
              <label>
                第二栏（每行一个要点）
                <textarea
                  value={slide.secondary.join("\n")}
                  onFocus={() => {
                    setField("secondary");
                    setQuote("");
                  }}
                  onChange={(e) => change("secondary", e.target.value)}
                />
              </label>
            )}
            {slide.table && (
              <div className="slide-table-fields">
                {[slide.table.columns, ...slide.table.rows].map((row, r) =>
                  row.map((cell, c) => {
                    const path = r
                      ? `table.rows.${r - 1}.${c}`
                      : `table.columns.${c}`;
                    return (
                      <label key={path}>
                        {r ? `第 ${r} 行第 ${c + 1} 列` : `第 ${c + 1} 列标题`}
                        <input
                          value={cell}
                          name={`slide-${path}`}
                          autoComplete="off"
                          onFocus={() => {
                            setField(path);
                            setQuote("");
                          }}
                          onChange={(e) => change(path, e.target.value)}
                        />
                      </label>
                    );
                  }),
                )}
              </div>
            )}
            {slide.layout === "image" && (
              <label>
                替换为已上传图片
                <select
                  value={slide.imageId}
                  name="slide-image"
                  autoComplete="off"
                  onFocus={() => {
                    setField("imageId");
                    setQuote("");
                  }}
                  onChange={(e) => change("imageId", e.target.value)}
                >
                  <option value={slide.imageId}>当前图片</option>
                  {project.attachments
                    .filter(
                      (a: any) =>
                        a.status === "ready" &&
                        a.mime.startsWith("image/") &&
                        a.id !== slide.imageId,
                    )
                    .map((a: any) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <label>
              演讲者备注
              <textarea
                value={slide.notes || ""}
                name="slide-notes"
                autoComplete="off"
                maxLength={4000}
                onFocus={() => {
                  setField("notes");
                  setQuote("");
                }}
                onChange={(e) => change("notes", e.target.value)}
              />
            </label>
            <div className="slide-editor-actions">
              <button
                disabled={
                  locked ||
                  nativePreview ||
                  draft.slides.length >= MAX_SLIDE_COUNT
                }
                onClick={() => pageAction("add")}
              >
                新增页
              </button>
              <button
                disabled={
                  locked ||
                  nativePreview ||
                  draft.slides.length >= MAX_SLIDE_COUNT
                }
                onClick={() => pageAction("copy")}
              >
                复制当前页
              </button>
              <button
                disabled={locked || nativePreview || safe === 0}
                onClick={() => pageAction("up")}
              >
                上移
              </button>
              <button
                disabled={
                  locked || nativePreview || safe === draft.slides.length - 1
                }
                onClick={() => pageAction("down")}
              >
                下移
              </button>
              <button
                disabled={locked || nativePreview || draft.slides.length <= 1}
                onClick={() => pageAction("delete")}
              >
                删除当前页
              </button>
            </div>
          </fieldset>
          <h3>内容评论</h3>
          <p>
            定位：第 {safe + 1} 页 · {fieldLabel(field)}。
            {dirty
              ? "请先保存或放弃草稿，再添加评论及调用 AI。"
              : "选中文字后可引用片段；也可评论整个内容块。"}
          </p>
          {quote && <blockquote>{quote}</blockquote>}
          <label>
            修改意见
            <textarea
              value={comment}
              maxLength={2000}
              name="slide-comment"
              autoComplete="off"
              placeholder="例如：补充这一段的具体优化顺序…"
              onChange={(e) => setComment(e.target.value)}
              disabled={locked || dirty}
            />
          </label>
          <button
            disabled={locked || dirty || !comment.trim()}
            onClick={() => void addComment()}
          >
            保存评论
          </button>
          <button
            disabled={
              locked ||
              dirty ||
              chosen.length === 0 ||
              (!project.modelReady && project.modelReady !== undefined)
            }
            onClick={() => void applyComments()}
          >
            按选中评论 AI 修改（{chosen.length}）
          </button>
          <p>
            旧版本评论保留供核对，不会自动套用到新版本；需要在最新版本重新定位。AI
            不会自动解决评论。
          </p>
          {comments.length === 0 && (
            <p>还没有评论。选择内容并写下第一条修改意见。</p>
          )}
          <ul className="slide-comment-list">
            {comments.map((c) => {
              const stale = c.version_id !== project.current_version;
              const page = draft.slides.findIndex(
                (s) => s.id === c.target.slideId,
              );
              return (
                <li key={c.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={chosen.includes(c.id)}
                      disabled={
                        locked ||
                        dirty ||
                        stale ||
                        c.resolved ||
                        (!chosen.includes(c.id) && chosen.length >= 20)
                      }
                      onChange={(e) =>
                        setChosen((ids) =>
                          e.target.checked
                            ? [...ids, c.id]
                            : ids.filter((x) => x !== c.id),
                        )
                      }
                    />
                    {page < 0 ? "原页面已删除" : `第 ${page + 1} 页`} ·{" "}
                    {c.resolved ? "已解决" : "待处理"}
                    {stale ? " · 旧版本" : ""}
                  </label>
                  <blockquote>
                    {c.quote || fieldLabel(c.target.field)}
                  </blockquote>
                  <p>{c.content}</p>
                  {page >= 0 && (
                    <button
                      onClick={() => {
                        onIndexChange(page);
                        setField(c.target.field);
                        setQuote("");
                      }}
                    >
                      定位页面
                    </button>
                  )}
                  <button
                    disabled={locked}
                    onClick={() =>
                      void perform(async () => {
                        await api(
                          `/projects/${project.id}/slide-comments/${c.id}`,
                          "PATCH",
                          { resolved: !c.resolved },
                        );
                        setChosen((ids) => ids.filter((x) => x !== c.id));
                        await onRefresh();
                      })
                    }
                  >
                    {c.resolved ? "重新打开评论" : "确认已解决"}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
