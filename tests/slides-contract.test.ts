import { test } from "node:test";
import assert from "node:assert/strict";
import { Slide } from "../src/schema.js";
import { readFileSync } from "node:fs";
const instructions = readFileSync(
  new URL("../src/handlers.ts", import.meta.url),
  "utf8",
);

const slide = { id: "a", title: "验收", body: ["正文"], secondary: [] };
test("slide schema rejects silently invisible image and secondary content", () => {
  assert.equal(
    Slide.safeParse({ ...slide, layout: "image", imageId: "asset" }).success,
    true,
  );
  assert.equal(Slide.safeParse({ ...slide, layout: "image" }).success, false);
  assert.equal(
    Slide.safeParse({ ...slide, layout: "bullets", imageId: "asset" }).success,
    false,
  );
  assert.equal(
    Slide.safeParse({ ...slide, layout: "bullets", secondary: ["hidden"] })
      .success,
    false,
  );
  assert.equal(
    Slide.safeParse({ ...slide, layout: "two-column", secondary: ["visible"] })
      .success,
    true,
  );
});
test("generation contract distinguishes source facts from suggested plans", () => {
  assert.match(instructions, /不.*虚构.*日期/);
  assert.match(instructions, /建议/);
  assert.match(instructions, /image.*imageId/);
});
test("bilingual generation contract preserves original currency units", () => {
  assert.match(instructions, /金额.*单位.*原样保留/);
  assert.match(instructions, /未经.*要求.*不.*换算/);
});

test("bilingual policy translates requested body without duplicating untranslated source", () => {
  assert.match(instructions, /双语.*标题与正文/);
  assert.match(instructions, /不重复.*原文冒充译文/);
  assert.doesNotMatch(instructions, /只翻译标签/);
});

test("generation contract separates production constraints from visible copy without hiding requested disclaimers", () => {
  assert.match(instructions, /不把.*制作指令.*当作正文/);
  assert.match(instructions, /用户明确要求的免责声明必须保留/);
});

test("two-column instructions keep semantic categories in their own columns", () => {
  assert.match(instructions, /body放第一类，secondary放第二类/);
  assert.match(instructions, /不把免责声明或制作约束单独充作一栏/);
});
