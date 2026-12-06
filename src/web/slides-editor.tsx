import React, { useEffect, useRef, useState } from "react";
import { MAX_SLIDE_COUNT } from "../limits.js";
import { Deck, type DeckData } from "../schema.js";
import { checkDeckLayout } from "../layout.js";
import type {
  NativePptxGeometryData,
  NativeTargetData,
  SlideTargetData,
} from "../slide-target.js";
import { requestApi as api } from "./api.js";
import { SlidesPreview } from "./slides-preview.js";

export type SlideSelectionContext = {
  target: SlideTargetData;
  quote: string;
  page: number;
  label: string;
  slideTitle: string;
};
export function fieldLabel(field: string) {
  if (field === "title") return "页面标题";
  if (field === "notes") return "演讲者备注";
  if (field === "imageId") return "页面图片";
  if (field === "body") return "正文";
  if (field === "secondary") return "右栏正文";
  const picture = /^picture\.(\d+)$/.exec(field);
  if (picture) return `第 ${Number(picture[1]) + 1} 张图片`;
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
  onSelectionChange,
  selection,
}: {
  project: any;
  index: number;
  onIndexChange: (i: number) => void;
  blocked: boolean;
  onRefresh: () => Promise<unknown>;
  onDirty: (dirty: boolean) => void;
  onSelectionChange?: (selection: SlideSelectionContext | null) => void;
  selection?: SlideSelectionContext | null;
}) {
  const base: DeckData = project.artifact;
  const nativePreview = Boolean(
    (project.artifact as any)?.nativePreviewUrls?.length ||
    (project.artifact as any)?.nativeBackgroundUrls?.length,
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
  const [field, setField] = useState("title");
  const [quote, setQuote] = useState("");
  const [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [nativeImages, setNativeImages] = useState<
    { slideId: string; field: string; attachmentId: string }[]
  >([]);
  const [nativeGeometry, setNativeGeometry] =
    useState<NativePptxGeometryData | null>(null);
  const [geometryLoading, setGeometryLoading] = useState(nativePreview);
  const [geometryError, setGeometryError] = useState("");
  const saveIdentity = useRef<{ signature: string; id: string } | null>(null);
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(base) || nativeImages.length > 0;
  const safe = Math.min(index, draft.slides.length - 1);
  const slide = draft.slides[safe];
  const locked = blocked || pending;
  useEffect(() => {
    if (!nativePreview) {
      setGeometryLoading(false);
      setGeometryError("");
      setNativeGeometry(null);
      return;
    }
    let cancelled = false;
    setGeometryLoading(true);
    setGeometryError("");
    void api(`/versions/${project.current_version}/native-targets`)
      .then((value) => {
        if (cancelled) return;
        const geometry = value as NativePptxGeometryData;
        if (
          !Number.isFinite(geometry?.aspectRatio) ||
          !Array.isArray(geometry?.slides) ||
          geometry.slides.length !== draft.slides.length
        )
          throw Error("PPTX 文本框定位与当前版本不一致");
        setNativeGeometry(geometry);
      })
      .catch((reason) => {
        if (!cancelled)
          setGeometryError(
            `无法读取真实PPT文本框位置：${(reason as Error).message}`,
          );
      })
      .finally(() => {
        if (!cancelled) setGeometryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.current_version, nativePreview, draft.slides.length]);
  const nativeTargets = nativeGeometry
    ? Object.fromEntries(
        nativeGeometry.slides.map((slideGeometry) => [
          slideGeometry.slideId,
          slideGeometry.targets,
        ]),
      )
    : ({} as Record<string, NativeTargetData[]>);
  const interactionReady =
    !nativePreview || (!geometryLoading && !geometryError);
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
  const replaceNativeImage = (index: number, attachmentId: string) => {
    const field = `picture.${index}`;
    setNativeImages((current) => [
      ...current.filter(
        (item) => item.slideId !== slide.id || item.field !== field,
      ),
      ...(attachmentId
        ? [{ slideId: slide.id, field, attachmentId }]
        : []),
    ]);
    setNotice(
      attachmentId
        ? "已选择替换图片；保存后会生成新的原生PPTX版本，位置和尺寸保持不变。"
        : "",
    );
    setError("");
  };
  const selectPage = (page: number) => {
    onIndexChange(page);
    setField("title");
    setQuote("");
    onSelectionChange?.(null);
  };
  const selectTarget = (name: string, selected: string) => {
    setField(name);
    setQuote(selected);
    onSelectionChange?.({
      target: { slideId: slide.id, field: name },
      quote: selected,
      page: safe,
      label: fieldLabel(name),
      slideTitle: slide.title,
    });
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
  const saveDraft = (candidate: DeckData) =>
    perform(async () => {
      Deck.parse(candidate);
      if (!nativePreview) checkDeckLayout(candidate);
      const signature = JSON.stringify({
        deck: candidate,
        nativeImages,
      });
      if (saveIdentity.current?.signature !== signature)
        saveIdentity.current = { signature, id: crypto.randomUUID() };
      await api(`/projects/${project.id}/slide-edits`, "POST", {
        baseRevision: project.revision,
        baseVersion: project.current_version,
        submissionId: saveIdentity.current.id,
        deck: candidate,
        nativeImages,
      });
      localStorage.removeItem(key);
      onDirty(false);
      await onRefresh();
      setNativeImages([]);
    });
  const save = () => saveDraft(draft);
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
  const selectedPicture = /^picture\.(\d+)$/.exec(field);
  return (
    <div className="slide-editor">
      <div className="slide-editor-toolbar">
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
      <p className="slide-workflow-hint">
        AI 批注：先点选要修改的 PPT 文本框或图片，再在左侧输入修改要求。图片会打开替换或缩放工具，并保留原位置和页面结构。
      </p>
      {geometryLoading && (
        <p role="status" className="slide-edit-notice">
          正在读取原生 PPTX 文本框位置…
        </p>
      )}
      {geometryError && (
        <p role="alert" className="slide-edit-alert">
          {geometryError}。为避免改错文本框，已暂停点选；请刷新后重试。
        </p>
      )}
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
        onIndexChange={selectPage}
        onTarget={selectTarget}
        selectedField={
          selection?.target.slideId === slide.id ? selection.target.field : ""
        }
        interactionMode="annotate"
        nativeTargets={nativeTargets}
        aspectRatio={nativeGeometry?.aspectRatio}
        interactionReady={interactionReady}
      />
      {false && (
        <section className="slide-edit-panel" aria-label="幻灯片更多编辑工具">
          <h3>第 {safe + 1} 页 · 表单微调</h3>
          <p>
            适合表格、备注和精确字段调整。手动修改不调用
            AI；换行表示一个新要点。
          </p>
          {nativePreview && (
            <p>
              当前是原生PPTX：文字和备注可在下方表单中修改；选中图片后可替换或缩放图片。页面增删、排序和版式变更请提交给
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
                {[slide.table!.columns, ...slide.table!.rows].map((row, r) =>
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
                  {(project.imageAssets || project.attachments)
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
            {nativePreview && selectedPicture && (
              <label>
                替换当前选中的第 {Number(selectedPicture![1]) + 1} 张图片
                <select
                  value={
                    nativeImages.find(
                      (item) =>
                        item.slideId === slide.id && item.field === field,
                    )?.attachmentId || ""
                  }
                  name="slide-native-image"
                  onChange={(event) =>
                    replaceNativeImage(
                      Number(selectedPicture![1]),
                      event.target.value,
                    )
                  }
                >
                  <option value="">选择项目中的图片</option>
                  {(project.imageAssets || project.attachments)
                    .filter(
                      (attachment: any) =>
                        attachment.status === "ready" &&
                        attachment.mime?.startsWith("image/"),
                    )
                    .map((attachment: any) => (
                      <option key={attachment.id} value={attachment.id}>
                        {attachment.name}
                      </option>
                    ))}
                </select>
                <span className="muted">
                  只替换图片内容，保留它在PPT中的位置、尺寸和层级。
                </span>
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
        </section>
      )}
    </div>
  );
}
