import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecentProjects } from "../src/web/recent-projects.js";

test("recent projects renders truthful private state rather than a fabricated gallery", () => {
  const empty = renderToStaticMarkup(
    <RecentProjects projects={[]} busy={false} onOpen={() => {}} />,
  );
  assert.match(empty, /从第一个想法开始/);
  assert.match(empty, /仅当前访客可见/);
  assert.ok(!empty.includes("recent-card"));
  const cards = renderToStaticMarkup(
    <RecentProjects
      projects={[
        { id: "a", title: "私有应用", kind: "web_app", current_version: "v1" },
        { id: "b", title: "演示任务", kind: "slides", active_run: "r1" },
        { id: "c", title: "新项目", kind: "web_app" },
      ]}
      busy={true}
      onOpen={() => {}}
    />,
  );
  assert.match(cards, /已保存版本 · 继续编辑/);
  assert.match(cards, /任务进行中/);
  assert.match(cards, /项目已创建 · 继续构建/);
  assert.equal((cards.match(/disabled=""/g) || []).length, 3);
  assert.ok(!cards.includes("<img"), "no invented generated result thumbnails");
});

test("recent projects limits real cards to six and escapes project titles", () => {
  const output = renderToStaticMarkup(
    <RecentProjects
      projects={Array.from({ length: 8 }, (_, i) => ({
        id: String(i),
        title: i === 0 ? "<script>unsafe</script>" : "项目" + i,
        kind: "slides" as const,
      }))}
      busy={false}
      onOpen={() => {}}
    />,
  );
  assert.equal((output.match(/class="recent-card"/g) || []).length, 6);
  assert.ok(output.includes("&lt;script&gt;unsafe&lt;/script&gt;"));
  assert.ok(!output.includes("项目6"));
});
