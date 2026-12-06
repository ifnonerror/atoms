import type { DeckData } from "./schema.js";
export type Box = {
  type: "text" | "shape" | "image";
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  fontSize?: number;
  color?: string;
  fill?: string;
  bold?: boolean;
  imageId?: string;
  field?: string;
};
/** Shared by browser, overflow checks and editable Office export. */
export const SLIDE_LINE_HEIGHT = 1.35;
function tint(background: string, foreground: string, amount: number) {
  return (
    "#" +
    [1, 3, 5]
      .map((i) =>
        Math.round(
          parseInt(background.slice(i, i + 2), 16) * (1 - amount) +
            parseInt(foreground.slice(i, i + 2), 16) * amount,
        )
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
export function layoutSlide(deck: DeckData, index: number): Box[] {
  const s = deck.slides[index],
    t = deck.theme;
  const cover = s.layout === "cover" || s.layout === "section";
  const surface = tint(t.background, t.foreground, 0.055);
  const rule = tint(t.background, t.foreground, 0.16);
  const muted = tint(t.background, t.foreground, 0.66);
  const boxes: Box[] = [];
  const shape = (x: number, y: number, w: number, h: number, fill: string) =>
    boxes.push({ type: "shape", x, y, w, h, fill });
  const text = (
    x: number,
    y: number,
    w: number,
    h: number,
    value: string,
    fontSize: number,
    color = t.foreground,
    bold = false,
    field?: string,
  ) =>
    boxes.push({
      type: "text",
      field,
      x,
      y,
      w,
      h,
      text: value,
      fontSize,
      color,
      bold,
    });
  shape(0, 0, 1280, 720, t.background);
  shape(64, 60, cover ? 120 : 48, 6, t.accent);
  if (cover) {
    // Editorial cover: generous title area, a distinct supporting-copy panel.
    text(64, 160, 1152, 158, s.title, 56, t.foreground, true, "title");
    if (s.body.length) {
      shape(64, 350, 1152, 260, surface);
      shape(64, 350, 4, 260, t.accent);
      text(
        92,
        372,
        1096,
        216,
        s.body.join("\n"),
        24,
        t.foreground,
        false,
        "body",
      );
    }
  } else {
    text(64, 95, 1152, 108, s.title, 40, t.foreground, true, "title");
    shape(64, 211, 1152, 1, rule);
    const list = (
      items: string[],
      x: number,
      w: number,
      numbered: boolean,
      field = "body",
    ) => {
      if (!items.length) return;
      const step = Math.min(112, 365 / items.length);
      items.forEach((value, i) => {
        const y = 235 + i * step;
        if (numbered) {
          text(
            x,
            y + 8,
            44,
            36,
            String(i + 1).padStart(2, "0"),
            20,
            t.accent,
            true,
          );
          text(
            x + 64,
            y + 8,
            w - 64,
            step - 16,
            value,
            24,
            t.foreground,
            false,
            `${field}.${i}`,
          );
        } else {
          shape(x, y + 20, 6, 6, t.accent);
          text(
            x + 24,
            y + 8,
            w - 24,
            step - 16,
            value,
            24,
            t.foreground,
            false,
            `${field}.${i}`,
          );
        }
        if (i < items.length - 1) shape(x, y + step - 1, w, 1, rule);
      });
    };
    if (s.layout === "two-column") {
      shape(64, 235, 552, 365, surface);
      shape(664, 235, 552, 365, surface);
      list(s.body, 88, 504, false);
      list(s.secondary, 688, 504, false, "secondary");
    } else if (s.layout === "image" && s.imageId) {
      list(s.body, 64, 540, false);
      shape(652, 235, 564, 365, surface);
      boxes.push({
        type: "image",
        x: 664,
        y: 247,
        w: 540,
        h: 341,
        imageId: s.imageId,
        field: "imageId",
      });
    } else if (s.layout === "table" && s.table) {
      const rows = [s.table.columns, ...s.table.rows];
      const cellW = 1152 / s.table.columns.length;
      const bodyH = 296 / s.table.rows.length;
      rows.forEach((row, r) =>
        row.forEach((value, c) => {
          const x = 64 + c * cellW,
            y = r === 0 ? 235 : 299 + (r - 1) * bodyH;
          const h = r === 0 ? 64 : bodyH;
          shape(
            x,
            y,
            cellW,
            h,
            r === 0 ? t.accent : r % 2 ? surface : t.background,
          );
          if (r > 0) shape(x, y + h - 1, cellW, 1, rule);
          text(
            x + 20,
            y + 14,
            cellW - 40,
            h - 28,
            value,
            r === 0 ? 22 : s.table!.rows.length >= 4 ? 20 : 24,
            r === 0 ? t.background : t.foreground,
            r === 0 || c === row.length - 1,
            r === 0 ? `table.columns.${c}` : `table.rows.${r - 1}.${c}`,
          );
        }),
      );
    } else {
      list(s.body, 64, 1152, s.layout === "summary");
    }
  }
  shape(64, 642, 1152, 1, rule);
  text(64, 664, 1000, 24, deck.title, 12, muted);
  text(
    1170,
    664,
    46,
    24,
    String(index + 1).padStart(2, "0"),
    12,
    t.accent,
    true,
  );
  return boxes;
}
export function checkDeckLayout(d: DeckData) {
  for (let i = 0; i < d.slides.length; i++)
    for (const b of layoutSlide(d, i)) {
      if (b.type !== "text") continue;
      const chars = Math.max(1, Math.floor(b.w / (b.fontSize! * 0.9)));
      const lines = b
        .text!.split("\n")
        .reduce((n, l) => n + Math.max(1, Math.ceil(l.length / chars)), 0);
      if (lines * b.fontSize! * SLIDE_LINE_HEIGHT > b.h)
        throw Error(`第 ${i + 1} 页文字可能溢出，请缩短内容或拆页`);
    }
}
