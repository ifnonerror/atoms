import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { layoutSlide, SLIDE_LINE_HEIGHT } from "../layout.js";
import type { DeckData } from "../schema.js";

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
}: {
  deck: DeckData;
  index: number;
  onTarget?: (field: string, quote: string) => void;
}) {
  const [picked, setPicked] = useState("");
  const nativePreview = (deck as any).nativePreviewUrls?.[index] as
    string | undefined;
  return (
    <div
      className="slide-canvas"
      style={{
        background: deck.theme.background,
        fontFamily: deck.theme.bodyFont || undefined,
      }}
      onMouseUp={(event) => {
        if (!onTarget) return;
        const element = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-slide-field]",
        );
        if (!element?.dataset.slideField) return;
        const quote = window.getSelection()?.toString() || "";
        setPicked(element.dataset.slideField);
        onTarget(element.dataset.slideField, quote);
      }}
    >
      {nativePreview && (
        <img
          src={nativePreview}
          alt={`第${index + 1}页原生PPT预览`}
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
      {layoutSlide(deck, index).map((b, i) => (
        <div
          key={i}
          data-slide-field={b.field}
          data-selected={onTarget && picked === b.field ? "true" : undefined}
          className={onTarget && b.field ? "slide-content-target" : undefined}
          style={{
            position: "absolute",
            left: b.x / 12.8 + "%",
            top: b.y / 7.2 + "%",
            width: b.w / 12.8 + "%",
            height: b.h / 7.2 + "%",
            color: nativePreview ? "transparent" : b.color,
            background: nativePreview ? "transparent" : b.fill,
            fontWeight: b.bold ? 700 : 400,
            fontSize: b.fontSize ? b.fontSize / 12.8 + "cqw" : undefined,
            fontFamily:
              b.field === "title"
                ? deck.theme.headingFont || deck.theme.bodyFont || undefined
                : deck.theme.bodyFont || undefined,
            whiteSpace: "pre-wrap",
            lineHeight: SLIDE_LINE_HEIGHT,
            overflow: "hidden",
            opacity: nativePreview && !onTarget ? 0 : undefined,
            cursor:
              nativePreview && onTarget && b.field ? "pointer" : undefined,
            border:
              nativePreview && onTarget && b.field
                ? "1px dashed rgba(59,130,246,.45)"
                : undefined,
          }}
        >
          {nativePreview ? (
            b.field ? (
              <span style={{ opacity: 0 }}>{b.text || b.field}</span>
            ) : null
          ) : b.type === "image" ? (
            <img
              src={"/api/attachments/" + b.imageId + "/content"}
              alt="幻灯片图片"
              width={Math.round(b.w)}
              height={Math.round(b.h)}
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          ) : (
            b.text
          )}
          {onTarget && b.field && (
            <button
              type="button"
              className="slide-target-button"
              aria-label={`选择${b.field === "title" ? "标题" : b.type === "image" ? "图片" : "内容"}：${b.text || "图片"}`}
              aria-pressed={picked === b.field}
              onClick={() => {
                setPicked(b.field!);
                onTarget(b.field!, "");
              }}
            >
              编辑 / 评论
            </button>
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
}: {
  deck: DeckData;
  version: string;
  index: number;
  onIndexChange: (index: number) => void;
  onTarget?: (field: string, quote: string) => void;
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
      <div className="slide-frame">
        <DeckSlide deck={deck} index={safe} onTarget={onTarget} />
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
              <DeckSlide deck={deck} index={i} />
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
