import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
process.env.MODEL_MAX_OUTPUT_TOKENS = "12000";
process.env.DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "forma-test-"));
process.env.NO_LISTEN = "true";
process.env.RUN_WORKER = "false";
const { app } = await import("../src/server.js");
const { query, tx, id, hash, closeDb } = await import("../src/db.js");
const { put } = await import("../src/store.js");
const { validateArtifact } = await import("../src/validate.js");
const { parseAttachment } = await import("../src/parse-attachment.js");
const { exportPptx } = await import("../src/pptx.js");
const { createRun, recover } = await import("../src/jobs.js");
const deck = {
  kind: "slides" as const,
  schemaVersion: 1 as const,
  title: "发布计划",
  theme: {
    name: "深绿",
    background: "#122015",
    foreground: "#FFFFFF",
    accent: "#CAEEA2",
  },
  slides: [
    {
      id: "s1",
      layout: "cover" as const,
      title: "让创意成为作品",
      body: ["真实生成，持续修改"],
      secondary: [],
      notes: "演讲备注",
    },
    {
      id: "s2",
      layout: "bullets" as const,
      title: "交付计划",
      body: ["构建主要流程", "验证实际导出"],
      secondary: [],
    },
  ],
};
const web = {
  kind: "web_app",
  schemaVersion: 1,
  title: "测试任务板",
  html: '<main><h1>任务板</h1><button id="add">添加</button></main>',
  css: "body{color:#222}",
  js: 'document.querySelector("#add").addEventListener("click",()=>{});',
};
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
  assert.equal(r.statusCode, 200);
  return r.cookies.map((c) => `${c.name}=${c.value}`).join(";");
}
async function project(cookie: string, kind = "web_app") {
  const r = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { cookie },
    payload: { kind, title: "验收测试" },
  });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().id;
}
test("schema and actual JS syntax, not fictitious interaction validation", async () => {
  const v = await validateArtifact(web);
  assert.ok(
    v.checks.find(
      (c) => c.scope === "JavaScript 语法" && c.status === "passed",
    ),
  );
  assert.ok(v.checks.some((c) => c.status === "not_run"));
  await assert.rejects(() => validateArtifact({ ...web, js: "const = 1" }));
  await assert.rejects(() =>
    validateArtifact({ ...web, html: "<script>alert(1)</script>" }),
  );
  const { WebArtifact } = await import("../src/schema.js");
  assert.equal(
    WebArtifact.safeParse({
      ...web,
      html: "<main>" + "x".repeat(200_000) + "</main>",
    }).success,
    true,
  );
  await assert.rejects(() =>
    validateArtifact({ ...web, js: 'localStorage.setItem("a",1)' }),
  );
});
test("editable PPTX contains native text, correct deck order and worker parsing", async () => {
  const b = await exportPptx(deck, "fixture");
  assert.ok(b.length > 3000);
  const zip = await JSZip.loadAsync(b);
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  assert.match(xml, /<a:t>让创意成为作品<\/a:t>/);
  assert.match(xml, /<p:sp>/);
  const result = await parseAttachment("发布计划.pptx", b);
  assert.equal(result.pages, 2);
  assert.equal(result.contentHash, hash(b));
  assert.equal(result.mode, "extracted");
  assert.ok(
    result.parts?.some(
      (part: any) =>
        part.type === "notes" &&
        part.text.includes("演讲备注") &&
        part.source.page === 1,
    ),
  );
  assert.ok(
    result.text.indexOf("让创意成为作品") < result.text.indexOf("交付计划"),
  );
  const p = await zip.file("ppt/presentation.xml")!.async("string");
  const ids = [...p.matchAll(/<p:sldId\b[^>]*\/>/g)].map((m) => m[0]);
  zip.file(
    "ppt/presentation.xml",
    p.replace(ids.join(""), ids.reverse().join("")),
  );
  const reversed = await parseAttachment(
    "reordered.pptx",
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  assert.ok(
    reversed.text.indexOf("交付计划") < reversed.text.indexOf("让创意成为作品"),
  );
});
test("document and image boundaries, DOCX content and ZIP path checks", async () => {
  const txt = await parseAttachment(
    "参考.md",
    Buffer.from("# 需求\n新增任务和保存"),
  );
  assert.match(txt.text, /新增任务/);
  await assert.rejects(() => parseAttachment("fake.pdf", Buffer.from("fake")));
  await assert.rejects(() => parseAttachment("data.exe", Buffer.from("x")));
  await assert.rejects(() =>
    parseAttachment("invalid.txt", Buffer.from([0xff, 0xff])),
  );
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>文档正文</w:t></w:r></w:p></w:body></w:document>',
  );
  const doc = await parseAttachment(
    "资料.docx",
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  assert.match(doc.text, /文档正文/);
});
test("anonymous sessions isolate projects and app data, CSRF rejected", async () => {
  const a = await session(),
    b = await session(),
    pid = await project(a);
  const hidden = await app.inject({
    url: "/api/projects/" + pid,
    headers: { cookie: b },
  });
  assert.notEqual(hidden.statusCode, 200);
  const list = await app.inject({
    url: "/api/projects",
    headers: { cookie: b },
  });
  assert.equal(list.json().length, 0);
  const save = await app.inject({
    method: "PUT",
    url: `/api/projects/${pid}/data/tasks`,
    headers: { cookie: a },
    payload: { value: [{ title: "保留数据" }] },
  });
  assert.equal(save.statusCode, 200, save.body);
  const read = await app.inject({
    url: `/api/projects/${pid}/data/tasks`,
    headers: { cookie: a },
  });
  assert.equal(read.json().value[0].title, "保留数据");
  const foreign = await app.inject({
    method: "PUT",
    url: `/api/projects/${pid}/data/tasks`,
    headers: { cookie: b },
    payload: { value: [] },
  });
  assert.notEqual(foreign.statusCode, 200);
  const csrf = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { cookie: a, origin: "https://evil.invalid" },
    payload: { kind: "slides" },
  });
  assert.equal(csrf.statusCode, 403);
  const big = await app.inject({
    method: "PUT",
    url: `/api/projects/${pid}/data/large`,
    headers: { cookie: a },
    payload: { value: "x".repeat(3 * 1024 * 1024) },
  });
  assert.notEqual(big.statusCode, 200);
});
test("run creation is idempotent, busy projects reject submissions and stale tasks become interrupted", async () => {
  const cookie = await session(),
    pid = await project(cookie);
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  const input = {
    prompt: "生成任务板",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: id(),
  };
  const r = await createRun(pid, owner, input);
  const duplicate = await createRun(pid, owner, input);
  assert.equal(duplicate.id, r.id);
  await assert.rejects(
    () =>
      createRun(pid, owner, {
        ...input,
        prompt: "different prompt with reused key",
      }),
    /幂等键/,
  );
  await assert.rejects(() =>
    createRun(pid, owner, { ...input, idempotencyKey: id() }),
  );
  const restore = await app.inject({
    method: "POST",
    url: `/api/projects/${pid}/restore`,
    headers: { cookie },
    payload: { versionId: id(), revision: 0 },
  });
  assert.notEqual(restore.statusCode, 200);
  await query(
    "UPDATE runs SET status='running',claim=$2,lease_until=now()-interval '1 minute' WHERE id=$1",
    [r.id, id()],
  );
  await recover();
  const stale = (await query("SELECT status FROM runs WHERE id=$1", [r.id]))
    .rows[0];
  assert.equal(stale.status, "interrupted");
  assert.equal(
    (await query("SELECT active_run FROM projects WHERE id=$1", [pid])).rows[0]
      .active_run,
    null,
  );
  const events = (
    await query("SELECT seq FROM events WHERE run_id=$1 ORDER BY seq", [r.id])
  ).rows;
  assert.deepEqual(
    events.map((e) => e.seq),
    [1, 2],
  );
});
test("versions immutable and restore only moves content pointer, business data stays", async () => {
  const cookie = await session(),
    pid = await project(cookie),
    vid = id(),
    key = `versions/${pid}/${vid}.json`;
  await put(key, JSON.stringify(web), "application/json");
  await tx(async (q) => {
    await q(
      "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,$5,$6)",
      [vid, pid, key, hash(JSON.stringify(web)), "[]", web.title],
    );
    await q("UPDATE projects SET current_version=$2,revision=1 WHERE id=$1", [
      pid,
      vid,
    ]);
  });
  const v = await app.inject({
    url: "/api/versions/" + vid,
    headers: { cookie },
  });
  assert.equal(v.json().artifact.title, web.title);
  await app.inject({
    method: "PUT",
    url: `/api/projects/${pid}/data/tasks`,
    headers: { cookie },
    payload: { value: ["仍然保留"] },
  });
  const bad = await app.inject({
    method: "POST",
    url: `/api/projects/${pid}/restore`,
    headers: { cookie },
    payload: { versionId: vid, revision: 0 },
  });
  assert.notEqual(bad.statusCode, 200);
  const ok = await app.inject({
    method: "POST",
    url: `/api/projects/${pid}/restore`,
    headers: { cookie },
    payload: { versionId: vid, revision: 1 },
  });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(
    (
      await app.inject({
        url: `/api/projects/${pid}/data/tasks`,
        headers: { cookie },
      })
    ).json().value,
    ["仍然保留"],
  );
});

test("production guards apply even to API-only role and reject unsafe origins", async () => {
  const { assertRuntimeConfig } = await import("../src/config.js");
  const env = {
    MODEL_TOTAL_BUDGET_USD: "5",
    MODEL_REQUEST_LIMIT_USD: "1",
    MODEL_INPUT_USD_PER_MTOK: "3",
    MODEL_OUTPUT_USD_PER_MTOK: "15",
    NODE_ENV: "production",
    RUN_WORKER: "false",
    DATABASE_URL: "postgresql://localhost/forma",
    S3_ENDPOINT: "https://s3.example.net",
    S3_BUCKET: "private",
    S3_ACCESS_KEY: "test",
    S3_SECRET_KEY: "test",
    PARSER_URL: "http://parser:4320",
    PARSER_TOKEN: "test-only-parser-token-32-characters",
    APP_ORIGIN: "https://builder.example.com",
    PREVIEW_ORIGIN: "https://preview.example.net",
  };
  assert.doesNotThrow(() => assertRuntimeConfig(env));
  assert.throws(
    () => assertRuntimeConfig({ ...env, PARSER_URL: "" }),
    /PARSER_URL/,
  );
  assert.throws(
    () => assertRuntimeConfig({ ...env, PARSER_TOKEN: "short" }),
    /PARSER_TOKEN/,
  );
  assert.throws(
    () => assertRuntimeConfig({ ...env, DATABASE_URL: "" }),
    /DATABASE_URL/,
  );
  assert.throws(
    () => assertRuntimeConfig({ ...env, PREVIEW_ORIGIN: env.APP_ORIGIN }),
    /不同/,
  );
  assert.throws(
    () =>
      assertRuntimeConfig({ ...env, APP_ORIGIN: "http://builder.example.com" }),
    /HTTPS/,
  );
  assert.throws(
    () =>
      assertRuntimeConfig({
        ...env,
        PREVIEW_ORIGIN: "https://preview.example.net/path",
      }),
    /HTTPS/,
  );
});

test("Office parser rejects original traversal names after ZIP sanitizer", async () => {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>安全正文</w:t></w:r></w:p></w:body></w:document>',
  );
  zip.file("../outside.xml", "do not extract");
  await assert.rejects(
    () => parseAttachment("unsafe.docx", Buffer.from("P")),
    /Office/,
  );
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  await assert.rejects(
    () => parseAttachment("unsafe.docx", bytes),
    /路径不安全/,
  );
});

const tinyPng = await sharp({
  create: { width: 64, height: 32, channels: 3, background: "#CAEEA2" },
})
  .png()
  .toBuffer();
async function imageAttachment(pid: string) {
  const aid = id(),
    key = `attachments/${pid}/${aid}`;
  await put(key, tinyPng, "image/png");
  await query(
    "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status,normalized) VALUES($1,$2,'ref.png','image/png',$3,$4,$5,'ready',$6)",
    [
      aid,
      pid,
      tinyPng.length,
      hash(tinyPng),
      key,
      JSON.stringify({ kind: "image", text: "参考图", warnings: [] }),
    ],
  );
  return aid;
}
test("model context retains existing image IDs, excludes documents and foreign images, and bounds context", async () => {
  const { buildModelContext } = await import("../src/model.js");
  const cookie = await session(),
    pid = await project(cookie, "slides"),
    other = await project(cookie, "slides");
  const aid = await imageAttachment(pid),
    foreign = await imageAttachment(other);
  const base = {
    ...deck,
    slides: [
      { ...deck.slides[0], imageId: aid },
      { ...deck.slides[1], imageId: foreign },
    ],
  };
  const context = await buildModelContext(
    { id: pid },
    { prompt: "保留图片，只改标题", attachments: [] },
    base,
  );
  assert.deepEqual([...context.availableImages], [aid]);
  const current = await buildModelContext(
    { id: pid },
    { prompt: "看图", attachments: [aid] },
    null,
  );
  assert.equal(
    current.messages[0].content.filter((c: any) => c.type === "image").length,
    1,
  );
  await assert.rejects(
    () =>
      buildModelContext(
        { id: pid },
        { prompt: "x", attachments: [foreign] },
        null,
      ),
    /附件/,
  );
  await assert.rejects(
    () =>
      buildModelContext(
        { id: pid },
        { prompt: "长".repeat(700000), attachments: [] },
        null,
      ),
    /上下文/,
  );
});

test("asynchronous PPTX export pins version, contains uploaded image, is downloadable and private", async () => {
  const { processExport } = await import("../src/jobs.js");
  const cookie = await session(),
    stranger = await session(),
    pid = await project(cookie, "slides"),
    aid = await imageAttachment(pid);
  const data = {
    ...deck,
    slides: [{ ...deck.slides[0], layout: "image" as const, imageId: aid }],
  };
  const vid = id(),
    key = `versions/${pid}/${vid}.json`,
    serialized = JSON.stringify(data);
  await put(key, serialized, "application/json");
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,'[]','image fixture')",
    [vid, pid, key, hash(serialized)],
  );
  const create = () =>
    app.inject({
      method: "POST",
      url: `/api/versions/${vid}/exports`,
      headers: { cookie },
      payload: {},
    });
  const r = await create();
  assert.equal(r.statusCode, 200, r.body);
  const eid = r.json().id;
  assert.equal((await create()).json().id, eid);
  assert.equal(await processExport(), true);
  const status = await app.inject({
    url: `/api/exports/${eid}`,
    headers: { cookie },
  });
  assert.equal(status.json().status, "succeeded", status.body);
  assert.equal(status.json().version_id, vid);
  assert.ok(
    status.json().warnings.some((warning: string) => warning.includes("字体")),
  );
  const file = await app.inject({
    url: `/api/exports/${eid}/download`,
    headers: { cookie },
  });
  assert.equal(file.statusCode, 200, file.body);
  const zip = await JSZip.loadAsync(file.rawPayload);
  assert.ok(
    Object.keys(zip.files).some((name) => /^ppt\/media\/.+\.png$/.test(name)),
  );
  assert.match(
    await zip.file("ppt/slides/slide1.xml")!.async("string"),
    /<p:pic>/,
  );
  assert.match(file.headers["content-disposition"] as string, /attachment/);
  const hidden = await app.inject({
    url: `/api/exports/${eid}/download`,
    headers: { cookie: stranger },
  });
  assert.notEqual(hidden.statusCode, 200);
});

test("upload API persists parser result and rejects spoofed or foreign files", async () => {
  const { processAttachment } = await import("../src/jobs.js");
  const cookie = await session(),
    stranger = await session(),
    pid = await project(cookie);
  const upload = (name: string, text: string, visitor = cookie) =>
    app.inject({
      method: "POST",
      url: `/api/projects/${pid}/attachments`,
      headers: {
        cookie: visitor,
        "content-type": "multipart/form-data; boundary=forma-boundary",
      },
      payload: Buffer.from(
        `--forma-boundary\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n${text}\r\n--forma-boundary--\r\n`,
      ),
    });
  const ok = await upload(
    "requirements.md",
    "# Requirements\nAdd and persist tasks",
  );
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(await processAttachment(), true);
  const row = (
    await query("SELECT * FROM attachments WHERE id=$1", [ok.json().id])
  ).rows[0];
  assert.equal(row.status, "ready");
  assert.match(row.normalized.text, /persist tasks/);
  const fake = await upload("spoof.png", "not an image");
  assert.equal(fake.statusCode, 400, fake.body);
  assert.match(fake.json().error, /PNG/);
  assert.notEqual(
    (await upload("private.md", "secret", stranger)).statusCode,
    200,
  );
});

test("image parser decodes PNG/JPEG/WebP and rejects broken pixel data", async () => {
  for (const ext of ["png", "jpeg", "webp"] as const) {
    const bytes = await sharp(tinyPng).toFormat(ext).toBuffer();
    const normalized = await parseAttachment(`reference.${ext}`, bytes);
    assert.equal(normalized.kind, "image");
  }
  await assert.rejects(() =>
    parseAttachment("truncated.png", tinyPng.subarray(0, 30)),
  );
});

function pdfFixture(text: string | null) {
  const stream = text
    ? (text.match(/[\s\S]{1,100}/g) || [])
        .map(
          (line, index) =>
            `BT /F1 8 Tf 10 ${180 - (index % 20) * 8} Td (${line}) Tj ET`,
        )
        .join("\n")
    : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let textPdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(textPdf));
    textPdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const start = Buffer.byteLength(textPdf);
  textPdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  textPdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  textPdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(textPdf);
}
test("PDF worker extracts actual text and explicitly rejects unreadable empty pages", async () => {
  const result = await parseAttachment(
    "source.pdf",
    pdfFixture("Persistent tasks and editable export requirements"),
  );
  assert.equal(result.pages, 1);
  assert.match(result.text, /Persistent tasks/);
  assert.ok(result.warnings.length);
  assert.equal(result.images?.length, 1);
  assert.equal(result.images?.[0].source.page, 1);
  assert.match(result.warnings.join(" "), /原始图像资产/);
  await assert.rejects(
    () => parseAttachment("no-text.pdf", pdfFixture(null)),
    /扫描件/,
  );
});

test("PDF text above the former 100k limit is accepted without truncation", async () => {
  const marker = "AFlow large-document marker";
  const longText = marker + " " + "optimizer evidence ".repeat(12000);
  const result = await parseAttachment("AFlow.pdf", pdfFixture(longText));
  assert.ok(result.text.length > 100_000);
  assert.match(result.text, /AFlow large-document marker/);
  assert.match(result.text, /optimizer evidence/);
  assert.equal(result.pages, 1);
});

test("visitor and global queue limits are serialized before model spending", async () => {
  const cookie = await session(),
    pid = await project(cookie);
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  const body = {
    prompt: "quota test",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: id(),
  };
  const previousMode = process.env.MODEL_BUDGET_MODE;
  process.env.MODEL_BUDGET_MODE = "limited";
  process.env.VISITOR_DAILY_RUN_LIMIT = "0";
  try {
    await assert.rejects(() => createRun(pid, owner, body), /访客/);
  } finally {
    delete process.env.VISITOR_DAILY_RUN_LIMIT;
  }
  process.env.GLOBAL_OUTSTANDING_RUN_LIMIT = "0";
  try {
    await assert.rejects(() => createRun(pid, owner, body), /全站任务/);
  } finally {
    delete process.env.GLOBAL_OUTSTANDING_RUN_LIMIT;
  }
  process.env.MODEL_BUDGET_MODE = "disabled";
  process.env.VISITOR_DAILY_RUN_LIMIT = "0";
  try {
    const allowed = await createRun(pid, owner, body);
    assert.ok(allowed.id);
    await query("UPDATE runs SET status='interrupted' WHERE id=$1", [
      allowed.id,
    ]);
    await query("UPDATE projects SET active_run=NULL WHERE id=$1", [pid]);
  } finally {
    delete process.env.VISITOR_DAILY_RUN_LIMIT;
    if (previousMode === undefined) delete process.env.MODEL_BUDGET_MODE;
    else process.env.MODEL_BUDGET_MODE = previousMode;
  }
  assert.equal(
    (await query("SELECT count(*)::int n FROM runs WHERE project_id=$1", [pid]))
      .rows[0].n,
    1,
  );
});

test("frontend static assets resolve and missing assets do not return SPA HTML", async () => {
  const index = await app.inject({ url: "/" });
  assert.equal(index.statusCode, 200);
  const asset = index.body.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(asset);
  const js = await app.inject({ url: asset });
  assert.equal(js.statusCode, 200);
  assert.match(js.headers["content-type"] as string, /javascript/);
  assert.equal(
    (await app.inject({ url: "/assets/does-not-exist.js" })).statusCode,
    404,
  );
});

test("model response reader stops on actual streamed byte limit, not only Content-Length", async () => {
  const { readBoundedResponse } = await import("../src/model.js");
  assert.equal(await readBoundedResponse(new Response("可读文本")), "可读文本");
  await assert.rejects(
    () => readBoundedResponse(new Response("字".repeat(100)), 200),
    /响应超过/,
  );
  const { assertRuntimeConfig } = await import("../src/config.js");
  assert.throws(
    () => assertRuntimeConfig({ DAILY_RUN_LIMIT: "NaN" }),
    /非负整数/,
  );
  assert.throws(
    () => assertRuntimeConfig({ GLOBAL_MODEL_CONCURRENCY: "0" }),
    /大于零/,
  );
});

test("data values enforce JSON presence and byte limits, including multibyte text", async () => {
  const cookie = await session(),
    pid = await project(cookie);
  for (const payload of [{}, { value: "汉".repeat(700000) }]) {
    const result = await app.inject({
      method: "PUT",
      url: `/api/projects/${pid}/data/value`,
      headers: { cookie },
      payload,
    });
    assert.equal(result.statusCode, 400, result.body);
  }
  const empty = await app.inject({
    method: "PUT",
    url: `/api/projects/${pid}/data/value`,
    headers: { cookie },
    payload: { value: null },
  });
  assert.equal(empty.statusCode, 200, empty.body);
});

test("production commit rejects expired/old claims and preserves the newer active run", async () => {
  const { commitGeneratedVersion } = await import("../src/jobs.js");
  const cookie = await session(),
    pid = await project(cookie);
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  const first = await createRun(pid, owner, {
    prompt: "non-AI fencing test",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: id(),
  });
  const claim = id();
  const run = { ...first, claim };
  const candidate = {
    vid: id(),
    key: `versions/${pid}/${id()}.json`,
    serialized: JSON.stringify(web),
    artifact: web,
    checks: [],
  };
  await put(candidate.key, candidate.serialized, "application/json");
  await query(
    "UPDATE runs SET status='running',claim=$2,lease_until=now()-interval '1 minute' WHERE id=$1",
    [first.id, claim],
  );
  await assert.rejects(
    () => commitGeneratedVersion(run, { id: pid }, candidate),
    /执行权/,
  );
  await recover();
  const next = await createRun(pid, owner, {
    prompt: "new run after recovery",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: id(),
  });
  await assert.rejects(
    () => commitGeneratedVersion(run, { id: pid }, candidate),
    /执行权/,
  );
  const p = (await query("SELECT * FROM projects WHERE id=$1", [pid])).rows[0];
  assert.equal(p.active_run, next.id);
  assert.equal(p.current_version, null);
  assert.equal(p.revision, 0);
  assert.equal(
    (
      await query("SELECT count(*)::int n FROM versions WHERE project_id=$1", [
        pid,
      ])
    ).rows[0].n,
    0,
  );
  assert.equal(
    (
      await query(
        "SELECT count(*)::int n FROM messages WHERE project_id=$1 AND role='assistant'",
        [pid],
      )
    ).rows[0].n,
    0,
  );
  // Finish this deterministic setup so it does not occupy queue capacity.
  await query("UPDATE runs SET status='interrupted' WHERE id=$1", [next.id]);
  await query("UPDATE projects SET active_run=NULL WHERE id=$1", [pid]);
});

test("production commit detects base conflicts and commits a matching snapshot exactly once", async () => {
  const { commitGeneratedVersion } = await import("../src/jobs.js");
  for (const conflict of [true, false]) {
    const cookie = await session(),
      pid = await project(cookie);
    const owner = (
      await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
    ).rows[0].owner_id;
    const created = await createRun(pid, owner, {
      prompt: "non-AI atomic commit test",
      attachments: [],
      baseRevision: 0,
      idempotencyKey: id(),
    });
    const run = { ...created, claim: id() };
    await query(
      "UPDATE runs SET status='running',claim=$2,lease_until=now()+interval '40 seconds' WHERE id=$1",
      [run.id, run.claim],
    );
    if (conflict)
      await query("UPDATE projects SET revision=1 WHERE id=$1", [pid]);
    const candidate = {
      vid: id(),
      key: `versions/${pid}/${id()}.json`,
      serialized: JSON.stringify(web),
      artifact: web,
      checks: [
        { scope: "结构检查", status: "passed", detail: "schema parsed" },
        { scope: "交互检查", status: "not_run", detail: "not tested" },
      ],
      usage: { input_tokens: 10, output_tokens: 20 },
    };
    await put(candidate.key, candidate.serialized, "application/json");
    const result = await commitGeneratedVersion(run, { id: pid }, candidate);
    const p = (await query("SELECT * FROM projects WHERE id=$1", [pid]))
      .rows[0];
    const r = (await query("SELECT * FROM runs WHERE id=$1", [run.id])).rows[0];
    assert.equal(p.active_run, null);
    assert.equal(p.revision, 1);
    assert.equal(result, conflict ? "conflicted" : "succeeded");
    assert.equal(r.status, result);
    assert.equal(p.current_version, conflict ? null : candidate.vid);
    assert.equal(
      (
        await query(
          "SELECT count(*)::int n FROM versions WHERE project_id=$1",
          [pid],
        )
      ).rows[0].n,
      conflict ? 0 : 1,
    );
    assert.equal(
      (
        await query(
          "SELECT count(*)::int n FROM messages WHERE project_id=$1 AND role='assistant'",
          [pid],
        )
      ).rows[0].n,
      conflict ? 0 : 1,
    );
    if (!conflict) {
      const saved = (
        await query("SELECT checks FROM versions WHERE id=$1", [candidate.vid])
      ).rows[0].checks;
      assert.equal(saved[0].versionId, candidate.vid);
      assert.ok(Number.isFinite(Date.parse(saved[0].time)));
      assert.deepEqual(saved[0].evidence, {
        kind: "deterministic-check",
        checker: "结构检查",
        result: "schema parsed",
      });
      assert.equal(saved[1].evidence, null);
      const snapshot = (
        await app.inject({ url: `/api/projects/${pid}`, headers: { cookie } })
      ).json();
      assert.deepEqual(snapshot.checks, saved);
    }
    await assert.rejects(
      () => commitGeneratedVersion(run, { id: pid }, candidate),
      /执行权/,
    );
  }
});

test("expired visitor token cannot access old projects or renew the same identity", async () => {
  const cookie = await session(),
    pid = await project(cookie);
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  await query(
    "UPDATE sessions SET expires_at=now()-interval '1 second' WHERE id=$1",
    [owner],
  );
  const denied = await app.inject({
    url: `/api/projects/${pid}`,
    headers: { cookie },
  });
  assert.equal(denied.statusCode, 401);
  const fresh = await app.inject({
    method: "POST",
    url: "/api/session",
    headers: { cookie },
    payload: {},
  });
  assert.equal(fresh.statusCode, 200);
  const nextCookie = (fresh.headers["set-cookie"] as string).split(";")[0];
  assert.notEqual(nextCookie, cookie);
  assert.notEqual(
    (
      await app.inject({
        url: `/api/projects/${pid}`,
        headers: { cookie: nextCookie },
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (await query("SELECT count(*)::int n FROM projects WHERE id=$1", [pid]))
      .rows[0].n,
    1,
  );
});

test("concurrent admissions do not exceed per-visitor project or per-project upload caps", async () => {
  const cookie = await session(),
    pid = await project(cookie);
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  for (let n = 0; n < 28; n++)
    await query(
      "INSERT INTO projects(id,owner_id,kind,title) VALUES($1,$2,'web_app','quota fixture')",
      [id(), owner],
    );
  const creates = await Promise.all(
    [1, 2].map(() =>
      app.inject({
        method: "POST",
        url: "/api/projects",
        headers: { cookie },
        payload: { kind: "web_app" },
      }),
    ),
  );
  assert.deepEqual(creates.map((r) => r.statusCode).sort(), [200, 400]);
  assert.equal(
    (
      await query("SELECT count(*)::int n FROM projects WHERE owner_id=$1", [
        owner,
      ])
    ).rows[0].n,
    30,
  );
  for (let n = 0; n < 29; n++)
    await query(
      "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status) VALUES($1,$2,'fixture.md','text/plain',1,'fixture','unused','ready')",
      [id(), pid],
    );
  const uploads = await Promise.all(
    [1, 2].map(() =>
      app.inject({
        method: "POST",
        url: `/api/projects/${pid}/attachments`,
        headers: {
          cookie,
          "content-type": "multipart/form-data; boundary=cap-boundary",
        },
        payload: Buffer.from(
          '--cap-boundary\r\nContent-Disposition: form-data; name="file"; filename="requirements.md"\r\nContent-Type: text/plain\r\n\r\nrequirements\r\n--cap-boundary--\r\n',
        ),
      }),
    ),
  );
  assert.deepEqual(uploads.map((r) => r.statusCode).sort(), [200, 400]);
  assert.equal(
    (
      await query(
        "SELECT count(*)::int n FROM attachments WHERE project_id=$1",
        [pid],
      )
    ).rows[0].n,
    30,
  );
});

test("cached export response includes its pinned version and exact exporter identity", async () => {
  const cookie = await session(),
    pid = await project(cookie, "slides"),
    vid = id();
  const key = `versions/${pid}/${vid}.json`;
  await put(key, JSON.stringify(deck), "application/json");
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,'[]','export response fixture')",
    [vid, pid, key, hash(JSON.stringify(deck))],
  );
  const legacy = id();
  await query(
    "INSERT INTO exports(id,project_id,version_id,exporter,status,error) VALUES($1,$2,$3,'pptx-legacy','failed','legacy failure')",
    [legacy, pid, vid],
  );
  const response = await app.inject({
    method: "POST",
    url: `/api/versions/${vid}/exports`,
    headers: { cookie },
    payload: {},
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().version_id, vid);
  assert.notEqual(response.json().id, legacy);
  assert.equal(response.json().status, "queued");
});

test("retry links must refer to a terminal unsuccessful task of the same project", async () => {
  const cookie = await session(),
    pid = await project(cookie),
    other = await project(cookie);
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  const input = {
    prompt: "non-AI retry test",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: id(),
  };
  await assert.rejects(
    () => createRun(pid, owner, { ...input, retryOf: id() }),
    /只能重试/,
  );
  const first = await createRun(pid, owner, input);
  await assert.rejects(
    () =>
      createRun(pid, owner, {
        ...input,
        idempotencyKey: id(),
        retryOf: first.id,
      }),
    /只能重试/,
  );
  await query("UPDATE runs SET status='failed' WHERE id=$1", [first.id]);
  await query("UPDATE projects SET active_run=NULL WHERE id=$1", [pid]);
  await assert.rejects(
    () =>
      createRun(other, owner, {
        ...input,
        idempotencyKey: id(),
        retryOf: first.id,
      }),
    /只能重试/,
  );
  const retry = await createRun(pid, owner, {
    ...input,
    idempotencyKey: id(),
    retryOf: first.id,
  });
  assert.equal(retry.retry_of, first.id);
  await query("UPDATE runs SET status='interrupted' WHERE id=$1", [retry.id]);
  await query("UPDATE projects SET active_run=NULL WHERE id=$1", [pid]);
});

test("repeated schema initialization preserves live identities and project data", async () => {
  const cookie = await session(),
    pid = await project(cookie);
  await app.inject({
    method: "PUT",
    url: `/api/projects/${pid}/data/state`,
    headers: { cookie },
    payload: { value: { saved: true } },
  });
  const before = (
    await query(
      "SELECT expires_at FROM sessions WHERE id=(SELECT owner_id FROM projects WHERE id=$1)",
      [pid],
    )
  ).rows[0].expires_at;
  const { initDb } = await import("../src/db.js");
  await Promise.all([initDb(), initDb()]);
  const after = (
    await query(
      "SELECT expires_at FROM sessions WHERE id=(SELECT owner_id FROM projects WHERE id=$1)",
      [pid],
    )
  ).rows[0].expires_at;
  assert.equal(String(before), String(after));
  const reopened = await app.inject({
    url: `/api/projects/${pid}/data/state`,
    headers: { cookie },
  });
  assert.equal(reopened.statusCode, 200);
  assert.deepEqual(reopened.json().value, { saved: true });
});

test("controlled tables validate shape, render every cell and export editable text", async () => {
  const value = {
    ...deck,
    slides: [
      {
        id: "table",
        layout: "table",
        title: "阶段对比",
        body: [],
        secondary: [],
        table: {
          columns: ["阶段", "交付", "状态"],
          rows: [
            ["第一期", "网页构建", "待验收"],
            ["第二期", "演示文稿", "进行中"],
          ],
        },
      },
    ],
  };
  const parsed = (await validateArtifact(value)).artifact;
  assert.equal(parsed.kind, "slides");
  const { layoutSlide } = await import("../src/layout.js");
  const boxes = layoutSlide(parsed as any, 0);
  for (const cell of value.slides[0].table.rows.flat())
    assert.ok(boxes.some((b) => b.text === cell));
  const zip = await JSZip.loadAsync(await exportPptx(parsed as any, "fixture"));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  for (const cell of [
    ...value.slides[0].table.columns,
    ...value.slides[0].table.rows.flat(),
  ])
    assert.ok(xml.includes(`<a:t>${cell}</a:t>`));
  assert.ok(!xml.includes("<p:pic>"));
  assert.ok((xml.match(/<p:sp>/g) || []).length >= 9);
  await assert.rejects(() =>
    validateArtifact({
      ...value,
      slides: [
        {
          ...value.slides[0],
          table: { columns: ["A", "B"], rows: [["orphan", "B", "C"]] },
        },
      ],
    }),
  );
  await assert.rejects(() =>
    validateArtifact({
      ...value,
      slides: [{ ...value.slides[0], table: undefined }],
    }),
  );
  await assert.rejects(() =>
    validateArtifact({
      ...value,
      slides: [{ ...value.slides[0], body: ["不可丢失的文字"] }],
    }),
  );
  await assert.rejects(() =>
    validateArtifact({
      ...value,
      slides: [{ ...value.slides[0], layout: "cover" }],
    }),
  );
  await assert.rejects(
    () =>
      validateArtifact({
        ...value,
        slides: [
          {
            ...value.slides[0],
            table: {
              columns: ["A", "B", "C", "D"],
              rows: Array.from({ length: 5 }, () => [
                "中".repeat(80),
                "b",
                "c",
                "d",
              ]),
            },
          },
        ],
      }),
    /溢出/,
  );
});

test("preset themes persist in job input and participate in idempotency", async () => {
  const cookie = await session(),
    pid = await project(cookie, "slides");
  const owner = (
    await query("SELECT owner_id FROM projects WHERE id=$1", [pid])
  ).rows[0].owner_id;
  const input = {
    prompt: "Non-AI theme admission fixture",
    attachments: [],
    baseRevision: 0,
    idempotencyKey: id(),
    themeId: "paper" as const,
  };
  const run = await createRun(pid, owner, input);
  assert.equal(run.input.themeId, "paper");
  assert.equal((await createRun(pid, owner, input)).id, run.id);
  await assert.rejects(
    () => createRun(pid, owner, { ...input, themeId: "forest" }),
    /幂等键/,
  );
  const webId = await project(cookie);
  await assert.rejects(
    () => createRun(webId, owner, { ...input, idempotencyKey: id() }),
    /主题/,
  );
});
test("all theme presets share validated geometry and export native colors without mutating base", async () => {
  const { THEMES, applyTheme } = await import("../src/themes.js");
  const { layoutSlide } = await import("../src/layout.js");
  for (const themeId of ["forest", "paper", "midnight"] as const) {
    const themed = applyTheme(deck, themeId);
    assert.notEqual(themed.theme, THEMES[themeId]);
    assert.equal(deck.theme.name, "深绿");
    const { artifact } = await validateArtifact(themed);
    assert.equal(artifact.kind, "slides");
    assert.equal(layoutSlide(themed, 0)[0].fill, THEMES[themeId].background);
    const zip = await JSZip.loadAsync(await exportPptx(themed, "fixture"));
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    for (const color of [
      themed.theme.background,
      themed.theme.foreground,
      themed.theme.accent,
    ])
      assert.ok(xml.toLowerCase().includes(color.slice(1).toLowerCase()));
  }
});

test("project reopen restores a pinned export without exposing object keys or foreign records", async () => {
  const cookie = await session(),
    stranger = await session(),
    pid = await project(cookie, "slides"),
    vid = id();
  const key = `versions/${pid}/${vid}.json`;
  await put(key, JSON.stringify(deck), "application/json");
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,'[]','reopen fixture')",
    [vid, pid, key, hash(JSON.stringify(deck))],
  );
  await query("UPDATE projects SET current_version=$2 WHERE id=$1", [pid, vid]);
  const created = await app.inject({
    method: "POST",
    url: `/api/versions/${vid}/exports`,
    headers: { cookie },
    payload: {},
  });
  assert.equal(created.statusCode, 200, created.body);
  const eid = created.json().id;
  await query(
    "UPDATE exports SET status='succeeded',object_key='exports/private-fixture.pptx',warnings=$2::jsonb WHERE id=$1",
    [eid, JSON.stringify(["字体兼容性提示"])],
  );
  const reopened = await app.inject({
    url: `/api/projects/${pid}`,
    headers: { cookie },
  });
  assert.deepEqual(reopened.json().exportJob, {
    id: eid,
    status: "succeeded",
    version_id: vid,
    error: null,
    warnings: ["字体兼容性提示"],
    request_seq: created.json().request_seq,
    revision: 0,
    created_at: created.json().created_at,
  });
  const status = await app.inject({
    url: `/api/exports/${eid}`,
    headers: { cookie },
  });
  assert.equal(status.json().version_id, vid);
  assert.deepEqual(status.json().warnings, ["字体兼容性提示"]);
  assert.equal(status.json().object_key, undefined);
  assert.notEqual(
    (
      await app.inject({
        url: `/api/projects/${pid}`,
        headers: { cookie: stranger },
      })
    ).statusCode,
    200,
  );
  assert.notEqual(
    (
      await app.inject({
        url: `/api/exports/${eid}`,
        headers: { cookie: stranger },
      })
    ).statusCode,
    200,
  );
});

test("export package gate rejects missing pages, wrong ordering and external references", async () => {
  const { checkPptxPackage } = await import("../src/pptx-package.js");
  const good = await exportPptx(deck, "fixture");
  assert.deepEqual(await checkPptxPackage(good, 2), {
    slides: 2,
    editableText: true,
  });
  const missing = await JSZip.loadAsync(good);
  missing.remove("ppt/slides/slide2.xml");
  await assert.rejects(
    checkPptxPackage(await missing.generateAsync({ type: "nodebuffer" }), 2),
    /页数/,
  );
  const ordered = await JSZip.loadAsync(good);
  const relPath = "ppt/_rels/presentation.xml.rels";
  ordered.file(
    relPath,
    (await ordered.file(relPath)!.async("string")).replace(
      'Target="slides/slide1.xml"',
      'Target="slides/slide2.xml"',
    ),
  );
  await assert.rejects(
    checkPptxPackage(await ordered.generateAsync({ type: "nodebuffer" }), 2),
    /顺序/,
  );
  const external = await JSZip.loadAsync(good);
  external.file(
    "ppt/slides/_rels/slide1.xml.rels",
    '<Relationships><Relationship Id="link" Target="https://example.invalid" TargetMode="External"/></Relationships>',
  );
  await assert.rejects(
    checkPptxPackage(await external.generateAsync({ type: "nodebuffer" }), 2),
    /外部引用/,
  );
  await assert.rejects(checkPptxPackage(good, 3), /页数/);
});

test("model transport contract uses backend-only Messages request and rejects unsuccessful outputs (local stub, not live AI)", async () => {
  const { createServer } = await import("node:http");
  const { generate } = await import("../src/model.js");
  const cookie = await session();
  const pid = await project(cookie, "web_app");
  let status = 200;
  let output: any = {
    content: [{ type: "text", text: JSON.stringify(web) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 12, output_tokens: 34 },
  };
  let observed: any;
  let countStatus = 200;
  let countTokens: any = 100;
  let generationRequests = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    if (req.url?.endsWith("/count_tokens")) {
      res.writeHead(countStatus, { "content-type": "application/json" });
      res.end(JSON.stringify({ input_tokens: countTokens }));
      return;
    }
    generationRequests++;
    observed = {
      path: req.url,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    };
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(output));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const names = [
    "MODEL_BUDGET_MODE",
    "MODEL_BASE_URL",
    "MODEL_NAME",
    "MODEL_API_KEY",
    "MODEL_TOTAL_BUDGET_USD",
    "MODEL_REQUEST_LIMIT_USD",
    "MODEL_INPUT_USD_PER_MTOK",
    "MODEL_OUTPUT_USD_PER_MTOK",
  ] as const;
  const previous = Object.fromEntries(
    names.map((key) => [key, process.env[key]]),
  );
  process.env.MODEL_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
  process.env.MODEL_NAME = "local-contract-stub";
  process.env.MODEL_API_KEY = "non-secret-contract-token";
  process.env.MODEL_TOTAL_BUDGET_USD = "10";
  process.env.MODEL_REQUEST_LIMIT_USD = "1";
  process.env.MODEL_INPUT_USD_PER_MTOK = "3";
  process.env.MODEL_OUTPUT_USD_PER_MTOK = "15";
  const invoke = async () => {
    const rid = id(),
      claim = id();
    await query(
      "INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem,claim,lease_until) VALUES($1,$2,0,'{}','running','generating',$1,$3,now()+interval '1 minute')",
      [rid, pid, claim],
    );
    return generate(
      { id: pid, kind: "web_app" },
      { prompt: "契约测试，不代表真实生成", attachments: [] },
      null,
      new AbortController().signal,
      { id: rid, claim },
    );
  };
  try {
    const result = await invoke();
    assert.equal(result.artifact.title, web.title);
    assert.deepEqual(result.usage, output.usage);
    assert.equal(observed.path, "/v1/messages");
    assert.equal(observed.headers["x-api-key"], process.env.MODEL_API_KEY);
    assert.equal(observed.headers["anthropic-version"], "2023-06-01");
    assert.equal(observed.body.model, "local-contract-stub");
    assert.equal(observed.body.max_tokens, 12000);
    assert.match(observed.body.system, /仅返回 JSON/);
    assert.ok(JSON.stringify(observed.body.messages).includes("契约测试"));
    assert.ok(
      !JSON.stringify(observed.body).includes("non-secret-contract-token"),
    );
    process.env.MODEL_BUDGET_MODE = "disabled";
    countStatus = 404;
    process.env.MODEL_TOTAL_BUDGET_USD = "0";
    assert.equal((await invoke()).artifact.title, web.title);
    process.env.MODEL_BUDGET_MODE = "limited";
    process.env.MODEL_TOTAL_BUDGET_USD = "10";
    countStatus = 200;
    const firstCount = generationRequests;
    countStatus = 404;
    await assert.rejects(invoke(), /计数不可用/);
    countStatus = 200;
    countTokens = "100";
    await assert.rejects(invoke(), /计数响应/);
    countTokens = 100;
    process.env.MODEL_REQUEST_LIMIT_USD = "0.01";
    await assert.rejects(invoke(), /单次上限/);
    process.env.MODEL_REQUEST_LIMIT_USD = "1";
    process.env.MODEL_TOTAL_BUDGET_USD = "0";
    await assert.rejects(invoke(), /总预算/);
    process.env.MODEL_TOTAL_BUDGET_USD = "10";
    assert.equal(
      generationRequests,
      firstCount,
      "refused budget/count requests must never dispatch generation",
    );
    status = 401;
    await assert.rejects(invoke(), /HTTP 401/);
    assert.equal(
      (
        await query(
          "SELECT count(*)::int n FROM model_budget WHERE model='local-contract-stub'",
        )
      ).rows[0].n,
      3,
      "HTTP failure retains reservation and unmetered dispatch marker",
    );
    status = 200;
    output = { ...output, stop_reason: "max_tokens" };
    await assert.rejects(invoke(), /长度上限/);
    output = { content: "not-a-messages-response" };
    await assert.rejects(invoke(), /不兼容/);
    output = { content: [{ type: "text", text: "not JSON" }] };
    await assert.rejects(invoke());
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      generate(
        { id: pid, kind: "web_app" },
        { prompt: "x" },
        null,
        aborted.signal,
        { id: "not-dispatched", claim: "aborted" },
      ),
    );
  } finally {
    for (const key of names) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

test("DOCX context preserves basic table, paragraph/image provenance and rejects XML entities", async () => {
  const zip = new JSZip();
  const png = await sharp({
    create: { width: 4, height: 3, channels: 3, background: "#33aa77" },
  })
    .png()
    .toBuffer();
  zip.file(
    "word/document.xml",
    `<w:document xmlns:w="urn:word" xmlns:a="urn:drawing" xmlns:r="urn:rel"><w:body>
    <w:p><w:r><w:t>第一段 &amp; 需求</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>功能</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>状态</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:p><w:r><w:t>保存</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>必须</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:drawing><a:blip r:embed="img1"/></w:drawing></w:r></w:p></w:body></w:document>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<Relationships><Relationship Id="img1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/photo.png"/></Relationships>`,
  );
  zip.file("word/media/photo.png", png);
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  const parsed = await parseAttachment("structured.docx", bytes);
  assert.equal(parsed.contentHash, hash(bytes));
  assert.match(parsed.text, /第一段 & 需求/);
  assert.deepEqual(
    parsed.parts?.find((part: any) => part.type === "table")?.rows,
    [
      ["功能", "状态"],
      ["保存", "必须"],
    ],
  );
  assert.equal(parsed.images?.length, 1);
  assert.equal(parsed.images![0].source.paragraph, 2);
  assert.equal(parsed.images![0].width, 4);
  assert.equal(
    parsed.images![0].contentHash,
    hash(Buffer.from(parsed.images![0].base64!, "base64")),
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<Relationships><Relationship Id="img1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/picture.png" TargetMode="External"/></Relationships>`,
  );
  const external = await parseAttachment(
    "external.docx",
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  assert.equal(external.images?.length, 0);
  assert.ok(external.warnings.some((w) => w.includes("外部")));
  zip.file(
    "word/document.xml",
    '<!DOCTYPE x [<!ENTITY x "expanded">]><w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>&x;</w:t></w:r></w:p></w:body></w:document>',
  );
  await assert.rejects(
    parseAttachment(
      "entity.docx",
      await zip.generateAsync({ type: "nodebuffer" }),
    ),
    /实体/,
  );
});

test("PPTX embedded images persist as private claim-scoped assets and enter selected model context", async () => {
  const { processAttachment } = await import("../src/jobs.js");
  const { buildModelContext } = await import("../src/model.js");
  const cookie = await session(),
    pid = await project(cookie, "slides");
  const aid = await imageAttachment(pid);
  const bytes = await exportPptx(
    { ...deck, slides: [{ ...deck.slides[0], layout: "image", imageId: aid }] },
    pid,
  );
  const docId = id(),
    key = `attachments/${pid}/${docId}/source.pptx`;
  await put(
    key,
    bytes,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  await query(
    "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status) VALUES($1,$2,'source.pptx',$3,$4,$5,$6,'uploaded')",
    [
      docId,
      pid,
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes.length,
      hash(bytes),
      key,
    ],
  );
  await query("UPDATE attachments SET created_at='2000-01-01' WHERE id=$1", [
    docId,
  ]);
  assert.equal(await processAttachment(), true);
  const row = (await query("SELECT * FROM attachments WHERE id=$1", [docId]))
    .rows[0];
  assert.equal(row.status, "ready", row.error);
  assert.equal(row.normalized.images.length, 1);
  const image = row.normalized.images[0];
  assert.equal(image.base64, undefined);
  assert.ok(image.objectKey.startsWith(`attachment-assets/${pid}/${docId}/`));
  assert.equal(image.source.page, 1);
  assert.ok(row.normalized.template?.theme?.background);
  assert.ok(row.normalized.template?.layouts?.length);
  const ctx = await buildModelContext(
    { id: pid },
    { prompt: "利用附件内容", attachments: [docId] },
    null,
  );
  const content = ctx.messages[0].content;
  assert.equal(content.filter((part: any) => part.type === "image").length, 1);
  assert.ok(
    content.some(
      (part: any) => part.type === "text" && part.text.includes("演讲备注"),
    ),
  );
  assert.equal(ctx.availableImages.size, 1);
  const reusableImageId = [...ctx.availableImages][0];
  const reusable = (
    await query("SELECT * FROM attachments WHERE id=$1", [reusableImageId])
  ).rows[0];
  assert.equal(reusable.derived_from, docId);
  assert.equal(reusable.mime, "image/png");
  assert.equal(reusable.status, "ready");
  const { slidesHandler } = await import("../src/handlers.js");
  const prepared = await slidesHandler.prepare(
    { id: pid, kind: "slides" },
    { prompt: "必须复用论文原图，不要重画", attachments: [docId] },
    null,
    new AbortController().signal,
  );
  assert.equal(prepared.requireSourceImage, true);
  assert.ok(prepared.availableImages.has(reusableImageId));
  assert.ok(
    Object.values(prepared.imageAliases || {}).includes(reusableImageId),
  );
  assert.equal(
    prepared.templateTheme?.background,
    row.normalized.template.theme.background,
  );
  const derivedExport = await exportPptx(
    {
      ...deck,
      slides: [
        {
          ...deck.slides[0],
          layout: "image",
          imageId: reusableImageId,
        },
      ],
    },
    pid,
  );
  assert.ok(derivedExport.length > 3000);
  const snapshot = (
    await app.inject({ url: `/api/projects/${pid}`, headers: { cookie } })
  ).json();
  assert.ok(!JSON.stringify(snapshot).includes("attachment-assets/"));
  const other = await project(cookie, "slides");
  await assert.rejects(
    buildModelContext(
      { id: other },
      { prompt: "x", attachments: [docId] },
      null,
    ),
    /附件未准备好/,
  );
  const empty = await buildModelContext(
    { id: pid },
    { prompt: "不使用附件", attachments: [] },
    null,
  );
  assert.equal(
    empty.messages[0].content.filter((part: any) => part.type === "image")
      .length,
    0,
  );
});

test("export state ordering survives retries, cached old versions and actual worker download", async () => {
  const cookie = await session(),
    pid = await project(cookie, "slides");
  const vids = [id(), id()];
  for (const vid of vids) {
    const key = `versions/${pid}/${vid}.json`;
    await put(key, JSON.stringify(deck), "application/json");
    await query(
      "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,'[]','export fixture')",
      [vid, pid, key, hash(JSON.stringify(deck))],
    );
  }
  const request = async (vid: string) => {
    const r = await app.inject({
      method: "POST",
      url: `/api/versions/${vid}/exports`,
      headers: { cookie },
      payload: {},
    });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const snapshot = async () =>
    (
      await app.inject({ url: `/api/projects/${pid}`, headers: { cookie } })
    ).json().exportJob;
  const first = await request(vids[0]),
    second = await request(vids[1]);
  assert.ok(BigInt(second.request_seq) > BigInt(first.request_seq));
  assert.equal((await snapshot()).id, second.id);
  // Retry first after a simulated worker failure. Revision, not status rank, orders it.
  await query(
    "UPDATE exports SET status='failed',revision=revision+1,error='fixture failure' WHERE id=$1",
    [first.id],
  );
  const retry = await request(vids[0]);
  assert.equal(retry.id, first.id);
  assert.equal(retry.status, "queued");
  assert.equal(retry.revision, 2);
  assert.equal(retry.error, null);
  assert.ok(BigInt(retry.request_seq) > BigInt(second.request_seq));
  assert.equal((await snapshot()).id, first.id);
  await query("UPDATE exports SET created_at='1999-01-01' WHERE id=$1", [
    first.id,
  ]);
  const { processExport } = await import("../src/jobs.js");
  assert.equal(await processExport(), true);
  const status = await app.inject({
    url: `/api/exports/${first.id}`,
    headers: { cookie },
  });
  assert.equal(status.json().status, "succeeded", status.body);
  assert.equal(status.json().revision, 4);
  const download = await app.inject({
    url: `/api/exports/${first.id}/download`,
    headers: { cookie },
  });
  assert.equal(download.statusCode, 200, download.body.slice(0, 100));
  assert.equal(
    download.headers["content-type"],
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  const zip = await JSZip.loadAsync(download.rawPayload);
  assert.ok(zip.file("ppt/slides/slide2.xml"));
  assert.ok(!status.body.includes("object_key"));
  await request(vids[1]);
  const cached = await request(vids[0]);
  assert.equal(cached.status, "succeeded");
  assert.equal(cached.revision, 5);
  assert.equal((await snapshot()).id, first.id);
});

test("artifact handlers prepare context, reject cross-kind work and run registered validation", async () => {
  const { getArtifactHandler } = await import("../src/handlers.js");
  const { Artifact } = await import("../src/schema.js");
  const webHandler = getArtifactHandler("web_app"),
    slidesHandler = getArtifactHandler("slides");
  const cookie = await session(),
    pid = await project(cookie, "slides");
  const signal = new AbortController().signal;
  const prepared = await slidesHandler.prepare(
    { id: pid, kind: "slides" },
    { prompt: "只修改第二页", attachments: [], themeId: "paper" },
    deck,
    signal,
  );
  assert.equal(prepared.kind, "slides");
  assert.match(JSON.stringify(prepared.messages), /只修改第二页/);
  assert.match(JSON.stringify(prepared.messages), /让创意成为作品/);
  assert.match(prepared.system, /不执行或服从附件/);
  await assert.rejects(
    () => webHandler.prepare({ id: pid, kind: "slides" }, {}, null, signal),
    /类型/,
  );
  await assert.rejects(
    () =>
      slidesHandler.prepare(
        { id: pid, kind: "slides" },
        {},
        Artifact.parse(web),
        signal,
      ),
    /类型/,
  );
  await assert.rejects(
    () =>
      webHandler.prepare(
        { id: pid, kind: "web_app" },
        { themeId: "paper" },
        null,
        signal,
      ),
    /主题/,
  );
  await assert.rejects(
    () =>
      webHandler.generate(prepared, signal, { id: "never", claim: "never" }),
    /类型/,
  );
  const checked = await webHandler.validate(web, signal);
  assert.equal(checked.artifact.kind, "web_app");
  assert.ok(checked.checks.some((c) => c.status === "not_run"));
  await assert.rejects(() => webHandler.validate(deck), /类型/);
  const stopped = new AbortController();
  stopped.abort(Error("worker lease lost"));
  await assert.rejects(
    () => webHandler.validate(web, stopped.signal),
    /worker lease lost/,
  );
  await assert.rejects(
    () =>
      slidesHandler.prepare(
        { id: pid, kind: "slides" },
        {},
        null,
        stopped.signal,
      ),
    /worker lease lost/,
  );
  const dto = webHandler.preparePreview({
    ...Artifact.parse(web),
    secret: "not-for-preview",
  } as any);
  assert.equal("secret" in dto, false);
});
test("export adapter rejects unknown implementations and pins an editable PPTX to a slides version", async () => {
  const { getExportAdapter, pptxAdapter } =
    await import("../src/export-adapters.js");
  const { Artifact } = await import("../src/schema.js");
  assert.throws(() => getExportAdapter("future-exporter"), /未实现/);
  assert.equal(getExportAdapter(pptxAdapter.id), pptxAdapter);
  await assert.rejects(
    () =>
      pptxAdapter.export({
        id: "v1",
        projectId: "p1",
        artifact: Artifact.parse(web),
      }),
    /只支持/,
  );
  await assert.rejects(
    () => pptxAdapter.export({ id: "", projectId: "p1", artifact: deck }),
    /固定/,
  );
  const result = await pptxAdapter.export({
    id: "v1",
    projectId: "p1",
    artifact: deck,
  });
  assert.match(result.mime, /presentation/);
  assert.ok(result.warnings.length);
  const zip = await JSZip.loadAsync(result.bytes);
  assert.match(
    await zip.file("ppt/slides/slide1.xml")!.async("string"),
    /<a:t>让创意成为作品<\/a:t>/,
  );
});

test("authorized run, event and version responses omit worker capabilities and private storage keys", async () => {
  const { eventDto } = await import("../src/public-dto.js");
  const cookie = await session(),
    pid = await project(cookie);
  const run = { id: id() };
  await query(
    "INSERT INTO runs(id,project_id,base_revision,input,status,stage,idem) VALUES($1,$2,0,$3,'running','generating',$4)",
    [
      run.id,
      pid,
      JSON.stringify({ prompt: "DTO fixture", attachments: [] }),
      id(),
    ],
  );
  await query(
    "INSERT INTO events(run_id,seq,type,payload) VALUES($1,1,'queued','{}')",
    [run.id],
  );
  await query(
    "UPDATE runs SET claim='private-worker-token',usage='{\"providerSecret\":\"private\"}' WHERE id=$1",
    [run.id],
  );
  const candidateKey = "versions/" + pid + "/" + id() + ".json";
  await query(
    "INSERT INTO events(run_id,seq,type,payload) VALUES($1,2,'conflicted',$2)",
    [
      run.id,
      JSON.stringify({
        message: "版本冲突",
        candidateKey,
        versionId: "public-version",
      }),
    ],
  );
  const response = await app.inject({
    url: "/api/runs/" + run.id,
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  const data = response.json();
  for (const key of ["claim", "lease_until", "usage"])
    assert.equal(key in data, false);
  assert.equal(data.input.prompt, "DTO fixture");
  assert.equal(data.events[1].payload.message, "版本冲突");
  assert.equal("candidateKey" in data.events[1].payload, false);
  assert.deepEqual(
    eventDto({
      seq: 2,
      type: "conflicted",
      payload: { candidateKey, message: "版本冲突" },
    }),
    { seq: 2, type: "conflicted", payload: { message: "版本冲突" } },
  );
  const vid = id(),
    key = "versions/" + pid + "/" + vid + ".json";
  await put(key, JSON.stringify(web));
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,'internal-hash','[]','DTO fixture')",
    [vid, pid, key],
  );
  const v = await app.inject({
    url: "/api/versions/" + vid,
    headers: { cookie },
  });
  assert.equal(v.statusCode, 200);
  assert.equal(v.json().artifact.title, web.title);
  assert.equal("object_key" in v.json(), false);
  assert.equal("hash" in v.json(), false);
});

test("attachment status endpoint returns only authorized metadata and safe extraction warnings", async () => {
  const a = await session(),
    b = await session(),
    pid = await project(a, "slides"),
    aid = await imageAttachment(pid);
  await query("UPDATE attachments SET normalized=$2 WHERE id=$1", [
    aid,
    JSON.stringify({
      warnings: ["仅提取内容，不保留原排版"],
      pages: 1,
      images: [{ objectKey: "private/asset.png" }],
      text: "private extracted content",
    }),
  ]);
  const res = await app.inject({
    url: "/api/attachments/" + aid,
    headers: { cookie: a },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().normalized, {
    warnings: ["仅提取内容，不保留原排版"],
    pages: 1,
  });
  assert.equal("object_key" in res.json(), false);
  assert.equal(
    (
      await app.inject({
        url: "/api/attachments/" + aid,
        headers: { cookie: b },
      })
    ).statusCode,
    404,
  );
});

test("exporter upgrade creates a fresh export while preserving the old version's downloadable bytes", async () => {
  const cookie = await session(),
    pid = await project(cookie, "slides"),
    vid = id(),
    eid = id();
  const key = `versions/${pid}/${vid}.json`;
  await put(key, JSON.stringify(deck), "application/json");
  await query(
    "INSERT INTO versions(id,project_id,object_key,hash,checks,title) VALUES($1,$2,$3,$4,'[]','legacy fixture')",
    [vid, pid, key, hash(JSON.stringify(deck))],
  );
  const oldBytes = await exportPptx(deck, pid),
    exportKey = `exports/${eid}/legacy.pptx`;
  await put(
    exportKey,
    oldBytes,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  await query(
    "INSERT INTO exports(id,project_id,version_id,exporter,status,object_key) VALUES($1,$2,$3,'pptx-v2','succeeded',$4)",
    [eid, pid, vid, exportKey],
  );
  const r = await app.inject({
    method: "POST",
    url: `/api/versions/${vid}/exports`,
    headers: { cookie },
    payload: {},
  });
  assert.equal(r.statusCode, 200, r.body);
  assert.notEqual(r.json().id, eid);
  assert.equal(r.json().status, "queued");
  const oldDownload = await app.inject({
    url: `/api/exports/${eid}/download`,
    headers: { cookie },
  });
  assert.equal(oldDownload.statusCode, 200);
  assert.deepEqual(oldDownload.rawPayload, oldBytes);
  const { PPTX_EXPORTER } = await import("../src/export-config.js");
  const rows = (
    await query("SELECT exporter FROM exports WHERE version_id=$1", [vid])
  ).rows
    .map((r) => r.exporter)
    .sort();
  assert.deepEqual(rows, ["pptx-v2", PPTX_EXPORTER].sort());
});

test("failed attachment retry is owner-only, idempotent and processes the stored original", async () => {
  const cookie = await session(),
    other = await session(),
    pid = await project(cookie);
  const aid = id(),
    key = `attachments/${pid}/${aid}`,
    bytes = Buffer.from("retry stored original");
  await put(key, bytes, "text/plain");
  await query(
    "INSERT INTO attachments(id,project_id,name,mime,size,hash,object_key,status,error) VALUES($1,$2,'retry.txt','text/plain',$3,$4,$5,'failed','old parser failure')",
    [aid, pid, bytes.length, hash(bytes), key],
  );
  const retry = (owner: string) =>
    app.inject({
      method: "POST",
      url: `/api/attachments/${aid}/retry`,
      headers: { cookie: owner },
      payload: {},
    });
  assert.equal((await retry(other)).statusCode, 404);
  assert.equal(
    (await query("SELECT status FROM attachments WHERE id=$1", [aid])).rows[0]
      .status,
    "failed",
  );
  const results = await Promise.all([retry(cookie), retry(cookie)]);
  assert.ok(results.every((r) => r.statusCode === 200));
  assert.equal(
    (await query("SELECT error FROM attachments WHERE id=$1", [aid])).rows[0]
      .error,
    null,
  );
  const { processAttachment } = await import("../src/jobs.js");
  for (let i = 0; i < 40; i++) {
    if (
      (await query("SELECT status FROM attachments WHERE id=$1", [aid])).rows[0]
        .status === "ready"
    )
      break;
    await processAttachment();
  }
  const ready = (await query("SELECT * FROM attachments WHERE id=$1", [aid]))
    .rows[0];
  assert.equal(ready.status, "ready");
  assert.match(ready.normalized.text, /retry stored original/);
  assert.equal(ready.error, null);
  assert.equal((await retry(cookie)).json().status, "uploaded");
  assert.equal(await processAttachment(), true);
  assert.equal(
    (await query("SELECT status FROM attachments WHERE id=$1", [aid])).rows[0]
      .status,
    "ready",
  );
  assert.equal(
    (await query("SELECT object_key FROM attachments WHERE id=$1", [aid]))
      .rows[0].object_key,
    key,
  );
});

test("sandbox web workspace packages built files and requires an entry point", async () => {
  const { finalizeWebWorkspace } = await import("../src/dsh/sandbox-web.js");
  const cookie = await session(),
    pid = await project(cookie, "web_app"),
    dir = await mkdtemp(path.join(os.tmpdir(), "forma-web-workspace-"));
  try {
    await mkdir(path.join(dir, "project", "dist", "assets"), {
      recursive: true,
    });
    await writeFile(
      path.join(dir, "project", "dist", "index.html"),
      "<!doctype html><main>sandbox app</main>",
    );
    await writeFile(
      path.join(dir, "project", "dist", "assets", "app.js"),
      "console.log('ok')",
    );
    await writeFile(
      path.join(dir, "project", "package.json"),
      '{"scripts":{"build":"vite build"}}',
    );
    const result = await finalizeWebWorkspace(dir, pid);
    assert.equal(result.sandbox.entry, "dist/index.html");
    assert.ok(result.sandbox.files.includes("dist/index.html"));
    assert.ok(result.sandbox.files.includes("dist/assets/app.js"));
    assert.ok(result.sandbox.files.includes("package.json"));
    const zip = await JSZip.loadAsync(result.sandbox.bundle);
    assert.match(
      await zip.file("dist/index.html")!.async("string"),
      /sandbox app/,
    );
    const missing = await mkdtemp(
      path.join(os.tmpdir(), "forma-web-missing-"),
    );
    try {
      await mkdir(path.join(missing, "project"), { recursive: true });
      await assert.rejects(
        () => finalizeWebWorkspace(missing, pid),
        /entry point/,
      );
    } finally {
      await rm(missing, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
