import { test } from "node:test";
import assert from "node:assert/strict";
import { Deck, type DeckData } from "../src/schema.js";
import { checkDeckLayout, layoutSlide } from "../src/layout.js";
import { THEMES } from "../src/themes.js";
function deck(count: number): DeckData {
  return {
    kind: "slides",
    schemaVersion: 1,
    title: "边界 / Capacity",
    theme: THEMES.paper,
    slides: Array.from({ length: count }, (_, i) => ({
      id: "page-" + i,
      layout: i === 0 ? "cover" : "two-column",
      title: "中英双语 / Bilingual",
      body: ["资料数字42万元、120家、87%", "保留事实，不作趋势推断"],
      secondary: i === 0 ? [] : ["建议：先检验，再修改"],
      notes: "合成边界样例，非AI质量证明",
    })),
  };
}
test("one and twelve-slide bilingual layouts retain visible text across every theme", () => {
  for (const theme of Object.values(THEMES))
    for (const count of [1, 12]) {
      const d = Deck.parse({ ...deck(count), theme });
      checkDeckLayout(d);
      for (let i = 0; i < count; i++) {
        const boxes = layoutSlide(d, i);
        const text = boxes
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n");
        for (const value of [
          d.slides[i].title,
          ...d.slides[i].body,
          ...d.slides[i].secondary,
        ])
          assert.ok(text.includes(value));
        for (const b of boxes) {
          assert.ok(
            b.x >= 0 && b.y >= 0 && b.x + b.w <= 1280 && b.y + b.h <= 720,
            "outside canvas",
          );
        }
      }
    }
  assert.equal(Deck.safeParse(deck(30)).success, true);
  assert.equal(Deck.safeParse(deck(31)).success, false);
});
test("over-capacity title, body and table fail visibly without truncating source", () => {
  const d = deck(1);
  const variants = [
    { ...d, slides: [{ ...d.slides[0], title: "密".repeat(160) }] },
    {
      ...d,
      slides: [
        {
          ...d.slides[0],
          layout: "bullets",
          body: Array(8).fill("密".repeat(120)),
        },
      ],
    },
    {
      ...d,
      slides: [
        {
          ...d.slides[0],
          layout: "table",
          body: [],
          table: {
            columns: ["甲", "乙", "丙", "丁"],
            rows: Array.from({ length: 5 }, () =>
              Array(4).fill("密".repeat(160)),
            ),
          },
        },
      ],
    },
  ];
  for (const value of variants) {
    const parsed = Deck.parse(value),
      before = JSON.stringify(parsed);
    assert.throws(() => checkDeckLayout(parsed), /溢出/);
    assert.equal(JSON.stringify(parsed), before);
  }
});
