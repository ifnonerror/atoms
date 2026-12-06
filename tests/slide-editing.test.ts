import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { assertCommentScope, targetValue } from "../src/slide-target.js";
import { editField, fieldLabel } from "../src/web/slides-editor.js";
import { Deck } from "../src/schema.js";
process.env.DATA_DIR = await mkdtemp(
  path.join(os.tmpdir(), "forma-slide-editor-"),
);
process.env.NO_LISTEN = "true";
process.env.RUN_WORKER = "false";
const { app } = await import("../src/server.js");
const { query, id, hash, closeDb } = await import("../src/db.js");
const { put } = await import("../src/store.js");
const { createRun } = await import("../src/jobs.js");
const { exportPptx } = await import("../src/pptx.js");
const base = Deck.parse({
  kind: "slides",
  schemaVersion: 1,
  title: "编辑测试",
  theme: {
    name: "纸白",
    background: "#FFFFFF",
    foreground: "#112233",
    accent: "#554488",
  },
  slides: [
    {
      id: "s1",
      layout: "cover",
      title: "原始标题",
      body: ["原始副标题"],
      notes: "原始备注",
    },
    {
      id: "s2",
      layout: "table",
      title: "表格",
      body: [],
      table: { columns: ["名称", "数量"], rows: [["示例", "42"]] },
    },
  ],
});
after(async () => {
  await app.close();
  await closeDb();
  await rm(process.env.DATA_DIR!, { recursive: true, force: true });
});
async function session() {
  const r = await app.inject({
    method: "POST",
    url: "/api/session",
    payload: {},
  });
  return r.cookies.map((c) => `${c.name}=${c.value}`).join(";");
}
async function fixture(cookie: string) {
  const r = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { cookie },
    payload: { kind: "slides", title: base.title },
  });
  const pid = r.json().id,
    vid = id(),
    key = `versions/${pid}/${vid}.json`;
  await put(key, JSON.stringify(base));
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,'[]',$5)",
    [vid, pid, key, hash(JSON.stringify(base)), base.title],
  );
  await query("UPDATE projects SET current_version=$2,revision=1 WHERE id=$1", [
    pid,
    vid,
  ]);
  return { pid, vid };
}
const post = (cookie: string, url: string, payload: any) =>
  app.inject({ method: "POST", url, headers: { cookie }, payload });
test("manual editing saves immutable native PPTX content, is idempotent and rejects stale/conflicting saves", async () => {
  const cookie = await session(),
    { pid, vid } = await fixture(cookie);
  const changed = editField(base, 0, "title", "直接修改的新标题");
  changed.slides[1].table!.rows[0][1] = "120";
  const payload = {
    baseRevision: 1,
    baseVersion: vid,
    submissionId: id(),
    deck: changed,
  };
  const r = await post(cookie, `/api/projects/${pid}/slide-edits`, payload);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(
    (await post(cookie, `/api/projects/${pid}/slide-edits`, payload))
      .statusCode,
    200,
  );
  const saved = (
    await app.inject({ url: `/api/projects/${pid}`, headers: { cookie } })
  ).json();
  assert.equal(saved.artifact.slides[0].title, "直接修改的新标题");
  assert.equal(saved.revision, 2);
  assert.equal(saved.versions.length, 2);
  const zip = await JSZip.loadAsync(await exportPptx(saved.artifact, "test"));
  assert.match(
    await zip.file("ppt/slides/slide1.xml")!.async("string"),
    /直接修改的新标题/,
  );
  assert.match(await zip.file("ppt/slides/slide2.xml")!.async("string"), /120/);
  assert.equal(
    (
      await post(cookie, `/api/projects/${pid}/slide-edits`, {
        ...payload,
        submissionId: id(),
      })
    ).statusCode,
    409,
  );
  const other = await session();
  assert.notEqual(
    (await post(other, `/api/projects/${pid}/slide-edits`, payload)).statusCode,
    200,
  );
  const invalid = structuredClone(changed);
  invalid.slides[0].body = ["长".repeat(600)];
  assert.equal(
    (
      await post(cookie, `/api/projects/${pid}/slide-edits`, {
        ...payload,
        submissionId: id(),
        deck: invalid,
      })
    ).statusCode,
    400,
  );
});
test("comments persist, bind exact version and quote, are private and manually resolved", async () => {
  const cookie = await session(),
    { pid, vid } = await fixture(cookie);
  const payload = {
    id: id(),
    versionId: vid,
    target: { slideId: "s1", field: "body" },
    quote: "副标题",
    content: "请展开描述",
  };
  const r = await post(cookie, `/api/projects/${pid}/slide-comments`, payload);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(
    (await post(cookie, `/api/projects/${pid}/slide-comments`, payload))
      .statusCode,
    200,
  );
  assert.equal(
    (
      await post(cookie, `/api/projects/${pid}/slide-comments`, {
        ...payload,
        id: id(),
        quote: "不存在的文字",
      })
    ).statusCode,
    400,
  );
  let saved = (
    await app.inject({ url: `/api/projects/${pid}`, headers: { cookie } })
  ).json();
  assert.equal(saved.comments.length, 1);
  assert.equal(saved.comments[0].resolved, false);
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  const body = {
    prompt: "按评论修改",
    attachments: [],
    baseRevision: 1,
    idempotencyKey: id(),
    commentIds: [payload.id],
  };
  const run = await createRun(pid, owner, body);
  assert.equal(run.input.comments[0].content, payload.content);
  const { getArtifactHandler } = await import("../src/handlers.js");
  const prepared = await getArtifactHandler("slides").prepare(
    { id: pid, kind: "slides" },
    run.input,
    base,
    new AbortController().signal,
  );
  assert.deepEqual(prepared.commentTargets, [payload.target]);
  assert.ok(JSON.stringify(prepared.messages).includes(payload.content));
  assert.equal(
    (
      await post(cookie, `/api/projects/${pid}/slide-edits`, {
        baseRevision: 1,
        baseVersion: vid,
        submissionId: id(),
        deck: editField(base, 0, "title", "冲突"),
      })
    ).statusCode,
    409,
  );
  await query("UPDATE projects SET active_run=NULL,revision=2 WHERE id=$1", [
    pid,
  ]);
  const resolved = await app.inject({
    method: "PATCH",
    url: `/api/projects/${pid}/slide-comments/${payload.id}`,
    headers: { cookie },
    payload: { resolved: true },
  });
  assert.equal(resolved.statusCode, 200);
  await assert.rejects(
    createRun(pid, owner, { ...body, baseRevision: 2, idempotencyKey: id() }),
    /已解决或属于旧版本/,
  );
  const other = await session();
  assert.notEqual(
    (
      await app.inject({
        method: "PATCH",
        url: `/api/projects/${pid}/slide-comments/${payload.id}`,
        headers: { cookie: other },
        payload: { resolved: false },
      })
    ).statusCode,
    200,
  );
});
test("comment scope rejects unrelated edits and invalid targets; direct field edits leave source intact", () => {
  const target = { slideId: "s1", field: "body" };
  const revised = editField(base, 0, "body", "详细第一点\n详细第二点");
  assert.equal(base.slides[0].body.length, 1);
  assertCommentScope(base, revised, [target]);
  assert.throws(
    () => assertCommentScope(base, base, [target], true),
    /没有实际修改/,
  );
  revised.slides[1].title = "不该改";
  assert.throws(() => assertCommentScope(base, revised, [target]), /范围外/);
  assert.throws(
    () => targetValue(base, { slideId: "missing", field: "title" }),
    /不存在/,
  );
  assert.equal(
    targetValue(base, { slideId: "s2", field: "table.rows.0.1" }),
    "42",
  );
  const pictureTarget = { slideId: "s1", field: "picture.0" };
  const pictureNormalised = structuredClone(base);
  pictureNormalised.theme.accent = "#000000";
  pictureNormalised.slides[0].layout = "image";
  assert.doesNotThrow(() =>
    assertCommentScope(base, pictureNormalised, [pictureTarget], true),
  );
  pictureNormalised.slides[0].title = "图片批注不应改标题";
  assert.throws(
    () => assertCommentScope(base, pictureNormalised, [pictureTarget]),
    /图片批注范围外/,
  );
});

test("selected slide context can drive a scoped AI edit without saving a comment first", async () => {
  const cookie = await session(),
    { pid } = await fixture(cookie),
    owner = (
      await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
    ).rows[0].owner_id;
  const body = {
    prompt: "把标题改得更有信息量",
    attachments: [],
    baseRevision: 1,
    idempotencyKey: id(),
    slideTargets: [
      {
        target: { slideId: "s1", field: "title" },
        quote: "原始标题",
      },
    ],
  };
  const run = await createRun(pid, owner, body);
  assert.deepEqual(run.input.slideTargets, body.slideTargets);
  assert.deepEqual(
    (
      await query(
        "SELECT context FROM messages WHERE run_id=$1 AND role='user'",
        [run.id],
      )
    ).rows[0].context,
    { slideTargets: body.slideTargets },
  );
  assert.deepEqual(run.input.comments, [
    {
      target: { slideId: "s1", field: "title" },
      quote: "原始标题",
      content: "按本次对话中的要求修改所选内容",
    },
  ]);
  const { getArtifactHandler } = await import("../src/handlers.js");
  const prepared = await getArtifactHandler("slides").prepare(
    { id: pid, kind: "slides" },
    run.input,
    base,
    new AbortController().signal,
  );
  assert.deepEqual(prepared.commentTargets, [
    { slideId: "s1", field: "title" },
  ]);
  const messages = JSON.stringify(prepared.messages);
  assert.match(messages, /把标题改得更有信息量/);
  assert.match(messages, /原始标题/);
  await query("UPDATE projects SET active_run=NULL WHERE id=$1", [pid]);
  await assert.rejects(
    createRun(pid, owner, {
      ...body,
      idempotencyKey: id(),
      slideTargets: [
        body.slideTargets[0],
        body.slideTargets[0],
      ],
    }),
    /不能重复选择/,
  );
  await assert.rejects(
    createRun(pid, owner, {
      ...body,
      idempotencyKey: id(),
      slideTargets: [
        {
          target: { slideId: "s1", field: "title" },
          quote: "已经不存在的原文",
        },
      ],
    }),
    /原文已变化/,
  );
});

test("stale comments cannot attach to a different current version and empty edits do not create versions", async () => {
  const cookie = await session(),
    { pid, vid } = await fixture(cookie);
  const unchanged = await post(cookie, `/api/projects/${pid}/slide-edits`, {
    baseRevision: 1,
    baseVersion: vid,
    submissionId: id(),
    deck: base,
  });
  assert.equal(unchanged.statusCode, 400);
  const changed = await post(cookie, `/api/projects/${pid}/slide-edits`, {
    baseRevision: 1,
    baseVersion: vid,
    submissionId: id(),
    deck: editField(base, 0, "notes", "New note"),
  });
  assert.equal(changed.statusCode, 200, changed.body);
  const stale = await post(cookie, `/api/projects/${pid}/slide-comments`, {
    id: id(),
    versionId: vid,
    target: { slideId: "s1", field: "title" },
    quote: "",
    content: "Update title",
  });
  assert.equal(stale.statusCode, 409);
});
test("direct edit rejects foreign image references and preserves the last saved version", async () => {
  const cookie = await session(),
    { pid, vid } = await fixture(cookie);
  const imageDeck = structuredClone(base);
  imageDeck.slides[0].layout = "image";
  imageDeck.slides[0].body = [];
  imageDeck.slides[0].imageId = id();
  const result = await post(cookie, `/api/projects/${pid}/slide-edits`, {
    baseRevision: 1,
    baseVersion: vid,
    submissionId: id(),
    deck: imageDeck,
  });
  assert.equal(result.statusCode, 400, result.body);
  const saved = (
    await app.inject({ url: `/api/projects/${pid}`, headers: { cookie } })
  ).json();
  assert.equal(saved.current_version, vid);
  assert.deepEqual(saved.artifact, base);
});
test("editor renders labeled controls and scope guards reject page/order/theme changes", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const React = await import("react");
  const { SlidesEditor } = await import("../src/web/slides-editor.js");
  const html = renderToStaticMarkup(
    React.createElement(SlidesEditor, {
      project: { id: "p", current_version: "v", artifact: base, comments: [] },
      index: 0,
      onIndexChange: () => {},
      blocked: false,
      onRefresh: async () => {},
      onDirty: () => {},
    }),
  );
  assert.ok(html.includes("AI 批注：先点选要修改的 PPT 文本框或图片"));
  assert.ok(!html.includes("T 直接编辑"));
  assert.ok(!html.includes("直接编辑：单击幻灯片中的文字"));
  assert.ok(!html.includes("更多工具"));
  assert.ok(!html.includes("内容评论"));
  assert.ok(!html.includes("保存评论"));
  assert.equal(fieldLabel("table.rows.0.1"), "表格第 1 行第 2 列");
  assert.equal(fieldLabel("body.1"), "正文第 2 项");
  assert.equal(fieldLabel("picture.0"), "第 1 张图片");
  for (const mutate of [
    (d: typeof base) => {
      d.theme.accent = "#000000";
    },
    (d: typeof base) => {
      d.slides.reverse();
    },
    (d: typeof base) => {
      d.slides[0].notes = "Unrelated note";
    },
  ]) {
    const result = structuredClone(base);
    mutate(result);
    assert.throws(
      () =>
        assertCommentScope(base, result, [{ slideId: "s1", field: "body" }]),
      /范围外/,
    );
  }
});
