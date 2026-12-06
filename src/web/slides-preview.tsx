import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { layoutSlide, SLIDE_LINE_HEIGHT } from "../layout.js";
import type { DeckData } from "../schema.js";
import { targetValue, type NativeTextBoxData } from "../slide-target.js";

export type SlideInteractionMode = "edit" | "annotate";

function fieldLabelForImage(field: string) {
  const match = /^picture\.(\d+)$/.exec(field);
  return match ? `第 ${Number(match[1]) + 1} 张图片` : "页面图片";
}

function fieldValue(deck: DeckData, index: number, field: string) {
  try {
    return targetValue(deck, {
      slideId: deck.slides[index].id,
      field,
    });
  } catch {
    return "";
  }
}

function styleBox(deck: DeckData, index: number, field: string) {
  const layout = layoutSlide(deck, index);
  return (
    layout.find((box) => box.field === field) ||
    layout.find((box) => box.field?.startsWith(field + "."))
  );
}

export function pageForKey(key: string, index: number, count: number) {
  if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(key))
    return Math.min(index + 1, count - 1);
  if (["ArrowLeft", "ArrowUp", "PageUp"].includes(key))
    return Math.max(index - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
/** Explicit navigation reveals the whole slide; passive renders preserve scroll. */
export function selectPreviewPage(
  viewport: Pick<HTMLElement, "scrollTop"> | null,
  onIndexChange: (index: number) => void,
  index: number,
) {
  onIndexChange(index);
  if (viewport) viewport.scrollTop = 0;
}
export function DeckSlide({
  deck,
  index,
  onTarget,
  onEdit,
  onEditCommit,
  selectedField,
  interactionMode = "edit",
  nativeTargets,
  interactionReady = true,
}: {
  deck: DeckData;
  index: number;
  onTarget?: (field: string, quote: string) => void;
  onEdit?: (field: string, value: string) => void;
  onEditCommit?: (field: string, value: string) => void;
  selectedField?: string;
  interactionMode?: SlideInteractionMode;
  nativeTargets?: NativeTextBoxData[];
  interactionReady?: boolean;
}) {
  const [localPicked, setLocalPicked] = useState("");
  const [editing, setEditing] = useState<{
    field: string;
    value: string;
  } | null>(null);
  const editingRef = useRef<{
    field: string;
    value: string;
  } | null>(null);
  useEffect(() => {
    setLocalPicked("");
    setEditing(null);
  }, [index]);
  const picked = selectedField ?? localPicked;
  const nativePreview = (deck as any).nativePreviewUrls?.[index] as
    string | undefined;
  const nativeBackground = (deck as any).nativeBackgroundUrls?.[index] as
    string | undefined;
  const editingWithTextlessBackground = Boolean(
    editing && nativeBackground && nativeTargets?.length,
  );
  const exactNativeLayer = Boolean(
    nativePreview && nativeTargets?.length && !editingWithTextlessBackground,
  );
  const textLayer = Boolean(
    nativeBackground &&
      nativeTargets?.length &&
      (!nativePreview || editingWithTextlessBackground),
  );
  const nativePptxLayer =
    textLayer ||
    exactNativeLayer ||
    Boolean(nativePreview && nativeTargets?.length);
  const backgroundImage = editingWithTextlessBackground
    ? nativeBackground
    : nativePreview || nativeBackground;
  const layout = layoutSlide(deck, index);
  const boxes =
    nativePptxLayer && nativeTargets
      ? nativeTargets.map((target) => {
          if (target.kind === "image")
            return {
              type: "image" as const,
              field: target.field,
              x: (target.x / 100) * 1280,
              y: (target.y / 100) * 720,
              w: (target.w / 100) * 1280,
              h: (target.h / 100) * 720,
              text: "",
              fontSize: 1,
              color: "transparent",
              fill: "transparent",
              bold: false,
              imageId: undefined as string | undefined,
            };
          const style = styleBox(deck, index, target.field);
          return {
            type: "text" as const,
            field: target.field,
            x: (target.x / 100) * 1280,
            y: (target.y / 100) * 720,
            w: (target.w / 100) * 1280,
            h: (target.h / 100) * 720,
            text: fieldValue(deck, index, target.field),
            fontSize: style?.fontSize || 24,
            color: target.fontColor || style?.color || deck.theme.foreground,
            fill: style?.fill,
            bold: target.bold ?? style?.bold,
            fontSizeCqw: target.fontSizeCqw,
            fontFamily: target.fontFamily,
            textAlign: target.textAlign,
            verticalAnchor: target.verticalAnchor,
            paddingLeftCqw: target.paddingLeftCqw,
            paddingRightCqw: target.paddingRightCqw,
            paddingTopCqw: target.paddingTopCqw,
            paddingBottomCqw: target.paddingBottomCqw,
            rotation: target.rotation,
          };
        })
      : layout;
  const commitEdit = (commitAndSave = false) => {
    const pending = editingRef.current;
    editingRef.current = null;
    if (pending) {
      onEdit?.(pending.field, pending.value);
      if (commitAndSave)
        onEditCommit?.(pending.field, pending.value);
    }
    setEditing(null);
  };
  return (
    <div
      className="slide-canvas"
      data-interaction={interactionMode}
      style={{
        background: deck.theme.background,
        fontFamily: deck.theme.bodyFont || undefined,
      }}
      onMouseUp={(event) => {
        if (!interactionReady) return;
        if (
          event.target instanceof HTMLTextAreaElement ||
          (event.target instanceof HTMLElement &&
            event.target.isContentEditable)
        )
          return;
        const element = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-slide-field]",
        );
        if (!element?.dataset.slideField) return;
        const field = element.dataset.slideField;
        if (interactionMode === "annotate") {
          if (!onTarget) return;
          const selected = window.getSelection()?.toString() || "";
          const quote =
            selected || fieldValue(deck, index, field).slice(0, 4000);
          setLocalPicked(field);
          onTarget(field, quote);
          return;
        }
        if (!onEdit) return;
        const next = { field, value: fieldValue(deck, index, field) };
        editingRef.current = next;
        setEditing(next);
      }}
    >
      {backgroundImage && (
        <img
          src={backgroundImage}
          alt={`第${index + 1}页原生PPT${textLayer ? "背景" : ""}预览`}
          width={1280}
          height={720}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
          }}
        />
      )}
      {boxes.map((b, i) => (
        <div
          key={i}
          data-editing-native={
            nativePptxLayer && editing?.field === b.field ? "true" : undefined
          }
          data-slide-field={b.field}
          data-slide-kind={b.type}
          data-selected={onTarget && picked === b.field ? "true" : undefined}
          className={[
            onTarget && b.field ? "slide-content-target" : "",
            textLayer && editing?.field === b.field
              ? "slide-inline-editor"
              : "",
          ]
            .filter(Boolean)
            .join(" ")}
          suppressContentEditableWarning
          aria-label={
            textLayer && editing?.field === b.field
              ? `直接编辑${b.field === "title" ? "页面标题" : "页面内容"}`
              : exactNativeLayer && b.type === "image"
                ? `${fieldLabelForImage(b.field || "")}，可选中添加修改要求`
                : undefined
          }
          style={{
            position: "absolute",
            left: b.x / 12.8 + "%",
            top: b.y / 7.2 + "%",
            width: b.w / 12.8 + "%",
            height: b.h / 7.2 + "%",
            color: textLayer
              ? b.color || deck.theme.foreground
              : nativePptxLayer
                ? "transparent"
                : b.color,
            background: nativePptxLayer ? "transparent" : b.fill,
            fontWeight: b.bold ? 700 : 400,
            fontSize:
              (b as any).fontSizeCqw
                ? (b as any).fontSizeCqw + "cqw"
                : b.fontSize
                  ? b.fontSize / 12.8 + "cqw"
                  : undefined,
            fontFamily:
              (b as any).fontFamily
                ? (b as any).fontFamily
                : b.field === "title"
                  ? deck.theme.headingFont || deck.theme.bodyFont || undefined
                  : deck.theme.bodyFont || undefined,
            textAlign: (b as any).textAlign ? (b as any).textAlign : undefined,
            transform:
              "rotation" in b && b.rotation
                ? `rotate(${b.rotation}deg)`
                : undefined,
            transformOrigin: "center",
            display:
              nativePptxLayer && editing?.field === b.field
                ? "flex"
                : undefined,
            flexDirection:
              nativePptxLayer && editing?.field === b.field
                ? "column"
                : undefined,
            justifyContent:
              nativePptxLayer && editing?.field === b.field
                ? "verticalAnchor" in b && b.verticalAnchor === "middle"
                  ? "center"
                  : "verticalAnchor" in b && b.verticalAnchor === "bottom"
                    ? "flex-end"
                    : "flex-start"
                : undefined,
            whiteSpace: "pre-wrap",
            lineHeight: SLIDE_LINE_HEIGHT,
            overflow: "hidden",
            cursor:
              exactNativeLayer && b.type === "image" && onTarget
                ? "pointer"
                : (nativePptxLayer && onTarget) || onEdit
                  ? "text"
                  : undefined,
          }}
        >
          {textLayer ? (
            editing?.field === b.field ? null : b.text
          ) : nativePptxLayer ? (
            b.field && editing?.field !== b.field ? (
              <span style={{ opacity: 0 }}>{b.text || b.field}</span>
            ) : null
          ) : nativePptxLayer ? null : b.type === "image" ? (
            <img
              src={"/api/attachments/" + b.imageId + "/content"}
              alt="幻灯片图片"
              width={Math.round(b.w)}
              height={Math.round(b.h)}
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          ) : editing && editing.field === b.field ? null : (
            b.text
          )}
          {editing &&
            b.field &&
            b.type === "text" &&
            editing.field === b.field && (
            <textarea
              className="slide-inline-input"
              aria-label={`直接编辑${b.field === "title" ? "页面标题" : "页面内容"}`}
              autoFocus
              value={editing?.value ?? ""}
              style={{
                color: textLayer
                  ? b.color || deck.theme.foreground
                  : nativePptxLayer
                    ? deck.theme.foreground
                    : b.color,
                caretColor: nativePptxLayer
                  ? b.color || deck.theme.foreground
                  : b.color,
                background: textLayer
                  ? "transparent"
                  : nativePptxLayer
                    ? deck.theme.background
                    : b.fill || deck.theme.background,
                boxShadow: textLayer
                  ? "0 0 0 2px rgba(65, 112, 190, 0.34)"
                  : undefined,
                textAlign: (b as any).textAlign
                  ? (b as any).textAlign
                  : undefined,
                ...(nativePptxLayer
                  ? {
                      position: "relative" as const,
                      inset: "auto",
                      flex: "0 0 auto",
                      height: "auto",
                      minHeight: "1lh",
                      maxHeight: "100%",
                      paddingLeft:
                        "paddingLeftCqw" in b && b.paddingLeftCqw !== undefined
                          ? b.paddingLeftCqw + "cqw"
                          : undefined,
                      paddingRight:
                        "paddingRightCqw" in b &&
                        b.paddingRightCqw !== undefined
                          ? b.paddingRightCqw + "cqw"
                          : undefined,
                      paddingTop:
                        "paddingTopCqw" in b && b.paddingTopCqw !== undefined
                          ? b.paddingTopCqw + "cqw"
                          : undefined,
                      paddingBottom:
                        "paddingBottomCqw" in b &&
                        b.paddingBottomCqw !== undefined
                          ? b.paddingBottomCqw + "cqw"
                          : undefined,
                    }
                  : {}),
              }}
              rows={Math.max(1, (editing?.value || "").split("\n").length)}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => {
                const value = event.target.value;
                const next = { field: b.field!, value };
                editingRef.current = next;
                setEditing(next);
              }}
              onBlur={() => commitEdit(false)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  editingRef.current = null;
                  setEditing(null);
                } else if (
                  event.key === "Enter" &&
                  (event.ctrlKey || event.metaKey)
                ) {
                  event.preventDefault();
                  commitEdit(true);
                }
              }}
            />
          )}
        </div>
      ))}
    </div>
  );
}
/** Overlay pins the exact deck object and version present at playback start. */
function Playback({
  deck,
  version,
  initial,
  onClose,
}: {
  deck: DeckData;
  version: string;
  initial: number;
  onClose: (index: number) => void;
}) {
  const [index, setIndex] = useState(initial);
  const indexRef = useRef(index),
    closeRef = useRef(onClose);
  indexRef.current = index;
  closeRef.current = onClose;
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const background = [...document.body.children]
      .filter(
        (element): element is HTMLElement =>
          element instanceof HTMLElement && element !== root.current,
      )
      .map((element) => ({ element, inert: element.inert }));
    background.forEach(({ element }) => {
      element.inert = true;
    });
    root.current?.focus();
    const keydown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current(indexRef.current);
        return;
      }
      if (e.key === "Tab") {
        const buttons = [
          ...root.current!.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ),
        ];
        const current = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const next = e.shiftKey
          ? current <= 0
            ? buttons.length - 1
            : current - 1
          : (current + 1) % buttons.length;
        e.preventDefault();
        buttons[next]?.focus();
        return;
      }
      // Space/Enter on an actual button must retain native button behavior.
      if (
        (e.key === " " || e.key === "Enter") &&
        (e.target as HTMLElement)?.closest("button")
      )
        return;
      const next = pageForKey(e.key, indexRef.current, deck.slides.length);
      if (next !== null) {
        e.preventDefault();
        setIndex(next);
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      document.body.style.overflow = overflow;
      background.forEach(({ element, inert }) => {
        element.inert = inert;
      });
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [deck]);
  return createPortal(
    <div
      ref={root}
      className="deck-playback"
      role="dialog"
      aria-modal="true"
      aria-label="幻灯片播放"
      tabIndex={-1}
    >
      <header>
        <div>
          <strong>{deck.title}</strong>
          <small>固定版本 {version.slice(0, 8)} · ← → 翻页 · Esc 退出</small>
        </div>
        <button onClick={() => onClose(index)}>退出播放 ✕</button>
      </header>
      <div className="playback-stage">
        <div className="playback-slide">
          <DeckSlide deck={deck} index={index} />
        </div>
      </div>
      <footer>
        <button
          aria-label="上一页"
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
        >
          ← 上一页
        </button>
        <span aria-live="polite">
          第 {index + 1} / {deck.slides.length} 页
        </span>
        <button
          aria-label="下一页"
          disabled={index === deck.slides.length - 1}
          onClick={() => setIndex(index + 1)}
        >
          下一页 →
        </button>
      </footer>
    </div>,
    document.body,
  );
}
export function SlidesPreview({
  deck,
  version,
  index,
  onIndexChange,
  onTarget,
  onEdit,
  onEditCommit,
  selectedField,
  interactionMode,
  nativeTargets,
  aspectRatio = 16 / 9,
  interactionReady,
}: {
  deck: DeckData;
  version: string;
  index: number;
  onIndexChange: (index: number) => void;
  onTarget?: (field: string, quote: string) => void;
  onEdit?: (field: string, value: string) => void;
  onEditCommit?: (field: string, value: string) => void;
  selectedField?: string;
  interactionMode?: SlideInteractionMode;
  nativeTargets?: Record<string, NativeTextBoxData[]>;
  aspectRatio?: number;
  interactionReady?: boolean;
}) {
  const [playing, setPlaying] = useState<{
    deck: DeckData;
    version: string;
    initial: number;
  } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const selectPage = (page: number) =>
    selectPreviewPage(viewport.current, onIndexChange, page);
  const safe = Math.max(0, Math.min(index, deck.slides.length - 1));
  return (
    <div className="slides-area" ref={viewport}>
      <div className="slide-frame" style={{ aspectRatio: String(aspectRatio) }}>
        <DeckSlide
          deck={deck}
          index={safe}
          onTarget={onTarget}
          onEdit={onEdit}
          onEditCommit={onEditCommit}
          selectedField={selectedField}
          interactionMode={interactionMode}
          nativeTargets={nativeTargets?.[deck.slides[safe].id]}
          interactionReady={interactionReady}
        />
      </div>
      <div className="slide-controls">
        <button
          aria-label="上一页"
          disabled={safe === 0}
          onClick={() => selectPage(safe - 1)}
        >
          ←
        </button>
        <span>
          {safe + 1} / {deck.slides.length}
        </span>
        <button
          aria-label="下一页"
          disabled={safe === deck.slides.length - 1}
          onClick={() => selectPage(safe + 1)}
        >
          →
        </button>
        <button onClick={() => setPlaying({ deck, version, initial: safe })}>
          ▶ 播放
        </button>
      </div>
      <div className="thumbnails">
        {deck.slides.map((s, i) => (
          <button
            key={s.id}
            className={safe === i ? "selected" : ""}
            onClick={() => selectPage(i)}
            aria-label={`第 ${i + 1} 页：${s.title}`}
            aria-pressed={safe === i}
          >
            <div className="thumbnail-preview" aria-hidden="true">
              <DeckSlide
                deck={deck}
                index={i}
                nativeTargets={nativeTargets?.[s.id]}
              />
            </div>
            <div className="thumbnail-label">
              <span>{String(i + 1).padStart(2, "0")}</span>
              {s.title}
            </div>
          </button>
        ))}
      </div>
      {playing && (
        <Playback
          {...playing}
          onClose={(page) => {
            setPlaying(null);
            if (playing.version === version) selectPage(page);
          }}
        />
      )}
    </div>
  );
}
