import { test, after } from "node:test";
import assert from "node:assert/strict";
import { Deck, type DeckData } from "../src/schema.js";
import {
  layoutSlide,
  checkDeckLayout,
  SLIDE_LINE_HEIGHT,
} from "../src/layout.js";
import { THEMES } from "../src/themes.js";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "forma-layout-"));
process.env.DATABASE_URL = "";
const { exportPptx } = await import("../src/pptx.js");
const { query, closeDb } = await import("../src/db.js");
after(async () => {
  await query("SELECT 1");
  await closeDb();
  await rm(process.env.DATA_DIR!, { recursive: true, force: true });
});
import JSZip from "jszip";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeckSlide } from "../src/web/slides-preview.js";

function fixture(): DeckData {
  return Deck.parse({
    kind: "slides",
    schemaVersion: 1,
    title: "Shared layout fixture",
    theme: THEMES.paper,
    slides: [
      "cover",
      "section",
      "bullets",
      "two-column",
      "image",
      "summary",
      "table",
    ].map((layout, i) => ({
      id: `s${i}`,
      layout,
      title: "微光试运行复盘",
      body:
        layout === "table"
          ? []
          : ["收入42万元，客户120家，续费率87%", "移动端加载慢"],
      secondary:
        layout === "two-column" ? ["先压缩首屏资源", "再优化付费引导"] : [],
      ...(layout === "image" ? { imageId: "fixture-image" } : {}),
      ...(layout === "table"
        ? {
            table: {
              columns: ["指标", "数值"],
              rows: [
                ["收入", "42万元"],
                ["客户", "120家"],
                ["续费率", "87%"],
                ["方案数", "2"],
                ["页数", "7"],
              ],
            },
          }
        : {}),
    })),
  });
}
test("all seven slide layouts retain text, fit bounds and avoid text-text overlap across themes", () => {
  for (const theme of Object.values(THEMES)) {
    const deck = { ...fixture(), theme };
    checkDeckLayout(deck);
    deck.slides.forEach((slide, i) => {
      const boxes = layoutSlide(deck, i);
      for (const box of boxes)
        assert.ok(
          box.x >= 0 &&
            box.y >= 0 &&
            box.w > 0 &&
            box.h > 0 &&
            box.x + box.w <= 1280.001 &&
            box.y + box.h <= 720.001,
        );
      const texts = boxes.filter((b) => b.type === "text");
      const rendered = texts.map((b) => b.text).join("\n");
      for (const value of [
        slide.title,
        ...slide.body,
        ...slide.secondary,
        ...(slide.table
          ? [...slide.table.columns, ...slide.table.rows.flat()]
          : []),
      ])
        assert.ok(rendered.includes(value));
      texts.forEach((a, j) =>
        texts.slice(j + 1).forEach((b) => {
          assert.ok(
            a.x + a.w <= b.x ||
              b.x + b.w <= a.x ||
              a.y + a.h <= b.y ||
              b.y + b.h <= a.y,
            `text overlap in ${slide.layout}`,
          );
        }),
      );
      if (slide.layout === "table") {
        const firstCell = texts.find((b) => b.text === "指标")!;
        assert.equal(firstCell.color, theme.background);
        assert.ok(
          boxes.some(
            (b) => b.type === "shape" && b.fill === theme.accent && b.y === 235,
          ),
        );
      }
    });
  }
});
test("summary numbering and cover copy do not insert fabricated substantive claims", () => {
  const deck = fixture();
  for (const i of [0, 5]) {
    const rendered = layoutSlide(deck, i)
      .filter((b) => b.type === "text")
      .map((b) => b.text!);
    const allowed = new Set([
      deck.title,
      deck.slides[i].title,
      ...deck.slides[i].body,
      deck.slides[i].body.join("\n"),
      "01",
      "02",
      "06",
    ]);
    for (const value of rendered) assert.ok(allowed.has(value), value);
  }
});
test("browser and native export share exact geometry, colors, text and explicit line height", async () => {
  const deck = fixture();
  deck.slides = [deck.slides[0], deck.slides[6]]; // No fake image lookup in export.
  const zip = await JSZip.loadAsync(
    await exportPptx(deck, "synthetic-project"),
  );
  for (let i = 0; i < deck.slides.length; i++) {
    const xml = await zip.file(`ppt/slides/slide${i + 1}.xml`)!.async("string");
    const html = renderToStaticMarkup(<DeckSlide deck={deck} index={i} />);
    assert.ok(html.includes(`line-height:${SLIDE_LINE_HEIGHT}`));
    assert.match(xml, /<a:spcPct val="135000"/);
    for (const box of layoutSlide(deck, i)) {
      assert.ok(
        xml.includes(
          `cx="${Math.round(box.w * 9525)}" cy="${Math.round(box.h * 9525)}"`,
        ),
      );
      if (box.color)
        assert.ok(xml.toUpperCase().includes(box.color.slice(1).toUpperCase()));
    }
    assert.match(xml, /微光试运行复盘/);
  }
});
