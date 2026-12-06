import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pageForKey, SlidesPreview } from "../src/web/slides-preview.js";
import type { DeckData } from "../src/schema.js";
test("playback navigation covers arrows, space, page keys and boundaries", () => {
  for (const key of ["ArrowRight", "ArrowDown", "PageDown", " "]) {
    assert.equal(pageForKey(key, 1, 3), 2);
    assert.equal(pageForKey(key, 2, 3), 2);
  }
  for (const key of ["ArrowLeft", "ArrowUp", "PageUp"]) {
    assert.equal(pageForKey(key, 1, 3), 0);
    assert.equal(pageForKey(key, 0, 3), 0);
  }
  assert.equal(pageForKey("Home", 2, 3), 0);
  assert.equal(pageForKey("End", 0, 3), 2);
  assert.equal(pageForKey("ArrowRight", 0, 1), 0);
  assert.equal(pageForKey("Escape", 1, 3), null);
  assert.equal(pageForKey("x", 1, 3), null);
});
test("slides preview renders shared thumbnails and accessible playback entry", () => {
  const deck: DeckData = {
    kind: "slides",
    schemaVersion: 1,
    title: "Non-AI fixture",
    theme: {
      name: "Dark",
      background: "#142218",
      foreground: "#F3F5EE",
      accent: "#CDEC9F",
    },
    slides: [1, 2].map((i) => ({
      id: String(i),
      title: `Page ${i}`,
      layout: "cover",
      body: ["Fixture"],
      secondary: [],
    })),
  };
  const html = renderToStaticMarkup(
    <SlidesPreview
      deck={deck}
      version="fixture-version"
      index={99}
      onIndexChange={() => {}}
    />,
  );
  assert.match(html, /▶ 播放/);
  assert.match(html, /aria-label="第 2 页：Page 2" aria-pressed="true"/);
  assert.equal((html.match(/class="slide-canvas"/g) || []).length, 3);
  assert.match(html, /aria-label="下一页" disabled/);
  assert.ok(!html.includes('role="dialog"'));
});

test("theme picker exposes each real preset and defers changes to generation", async () => {
  const { ThemePicker } = await import("../src/web/theme-picker.js");
  const html = renderToStaticMarkup(
    <ThemePicker value="paper" onChange={() => {}} />,
  );
  assert.match(html, /value="paper" selected=""/);
  for (const name of ["森绿", "纸白", "午夜蓝", "随下次生成或修改保存"])
    assert.ok(html.includes(name));
  const disabled = renderToStaticMarkup(
    <ThemePicker value="" disabled onChange={() => {}} />,
  );
  assert.match(disabled, /disabled=""/);
});

test("explicit retry restores attachments, theme and failed-run lineage without mutation", async () => {
  const { retryDraft } = await import("../src/web/retry-draft.js");
  const run = {
    id: "failed-run",
    status: "failed",
    input: {
      prompt: "保留图表，修改标题",
      attachments: ["image-id"],
      themeId: "paper",
    },
  };
  const draft = retryDraft(run);
  assert.deepEqual(draft, {
    retryOf: "failed-run",
    prompt: run.input.prompt,
    attachments: ["image-id"],
    themeId: "paper",
  });
  draft.attachments.push("new-id");
  assert.deepEqual(run.input.attachments, ["image-id"]);
  for (const status of ["interrupted", "conflicted"])
    assert.equal(retryDraft({ ...run, status }).retryOf, run.id);
  assert.equal(
    retryDraft({ ...run, input: { prompt: "原始需求" } }).themeId,
    "",
  );
  for (const status of ["queued", "running", "succeeded"])
    assert.throws(() => retryDraft({ ...run, status }), /仅失败/);
  const fallback = retryDraft(
    {
      ...run,
      input: { prompt: "没有直接附件", attachments: [] },
    },
    [
      { role: "assistant", attachment_ids: ["ignored"] },
      { role: "user", attachment_ids: ["pdf-id", "template-id"] },
    ],
  );
  assert.deepEqual(fallback.attachments, ["pdf-id", "template-id"]);
});

test("explicit preview navigation reveals slide top, including reselect, without changing horizontal position", async () => {
  const { selectPreviewPage } = await import("../src/web/slides-preview.js");
  const viewport = { scrollTop: 102, scrollLeft: 80 };
  const calls: number[] = [];
  selectPreviewPage(viewport, (page) => calls.push(page), 3);
  assert.equal(viewport.scrollTop, 0);
  assert.equal(viewport.scrollLeft, 80);
  viewport.scrollTop = 102;
  selectPreviewPage(viewport, (page) => calls.push(page), 3);
  assert.equal(viewport.scrollTop, 0);
  assert.deepEqual(calls, [3, 3]);
  selectPreviewPage(null, (page) => calls.push(page), 0);
  assert.deepEqual(calls, [3, 3, 0]);
});
