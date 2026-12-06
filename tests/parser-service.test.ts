import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { createHash } from "node:crypto";
import sharp from "sharp";
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import { parserEndpoint } from "../src/parser-contract.js";
import { parseAttachment } from "../src/parse-attachment.js";

const token = "parser-test-only-secret-32-characters";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
function pdfFixture() {
  const stream =
    "BT /F1 12 Tf 20 100 Td (Isolated parser extracts actual source text) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((v, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${v}\nendobj\n`;
  });
  const start = Buffer.byteLength(out);
  out +=
    `xref\n0 6\n0000000000 65535 f \n` +
    offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(
    out + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`,
  );
}
test("parser endpoint fails closed in production and rejects unsafe configuration", () => {
  assert.equal(parserEndpoint({ NODE_ENV: "test" }), null);
  assert.throws(() => parserEndpoint({ NODE_ENV: "production" }), /PARSER_URL/);
  for (const url of [
    "file:///tmp",
    "http://user:pass@parser",
    "http://parser/path",
    "http://parser/?token=x",
    "http://parser/#x",
  ])
    assert.throws(() =>
      parserEndpoint({ PARSER_URL: url, PARSER_TOKEN: token }),
    );
  assert.throws(
    () =>
      parserEndpoint({ PARSER_URL: "http://parser", PARSER_TOKEN: "short" }),
    /32/,
  );
  assert.equal(
    parserEndpoint({ PARSER_URL: "http://parser:4320", PARSER_TOKEN: token }),
    "http://parser:4320",
  );
});
test(
  "real parser process extracts supported formats, enforces auth and busy lane, rejects corrupt files without fallback",
  { timeout: 60000 },
  async () => {
    const port = await freePort(),
      endpoint = `http://127.0.0.1:${port}`;
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/parser-server.ts"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          NODE_ENV: "production",
          PARSER_PORT: String(port),
          PARSER_TOKEN: token,
        },
      },
    );
    let logs = "";
    child.stdout!.on("data", (b) => (logs += b));
    child.stderr!.on("data", (b) => (logs += b));
    const previous = {
      url: process.env.PARSER_URL,
      token: process.env.PARSER_TOKEN,
    };
    try {
      let ready = false;
      for (let i = 0; i < 100; i++) {
        assert.equal(child.exitCode, null, logs);
        try {
          const r = await fetch(endpoint);
          if (r.status === 401) {
            ready = true;
            break;
          }
        } catch {}
        await sleep(100);
      }
      assert.ok(ready, logs);
      process.env.PARSER_URL = endpoint;
      process.env.PARSER_TOKEN = token;
      const post = (name: string, bytes: Buffer) =>
        fetch(endpoint + "/parse?name=" + encodeURIComponent(name), {
          method: "POST",
          headers: { authorization: "Bearer " + token },
          body: new Uint8Array(bytes),
        });
      assert.equal((await post("../bad.txt", Buffer.from("x"))).status, 400);
      assert.equal((await post("bad.png", Buffer.from("not png"))).status, 422);
      assert.equal((await post("empty.txt", Buffer.alloc(0))).status, 422);
      for (const ext of ["txt", "md"]) {
        const b = Buffer.from("真实需求：支持保存和导出");
        const out = await parseAttachment("requirements." + ext, b);
        assert.match(out.text, /真实需求/);
        assert.equal(
          out.contentHash,
          createHash("sha256").update(b).digest("hex"),
        );
      }
      for (const ext of ["png", "jpeg", "webp"] as const) {
        const b = await sharp({
          create: { width: 12, height: 8, channels: 3, background: "#eeffcc" },
        })
          .toFormat(ext)
          .toBuffer();
        assert.equal(
          (await parseAttachment("reference." + ext, b)).kind,
          "image",
        );
      }
      const zip = new JSZip();
      zip.file(
        "word/document.xml",
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>文档来源要求</w:t></w:r></w:p></w:body></w:document>',
      );
      assert.match(
        (
          await parseAttachment(
            "source.docx",
            await zip.generateAsync({ type: "nodebuffer" }),
          )
        ).text,
        /文档来源/,
      );
      const embedded = await sharp({
        create: { width: 16, height: 9, channels: 3, background: "#aaddff" },
      })
        .png()
        .toBuffer();
      zip.file(
        "word/document.xml",
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>文档来源要求</w:t><w:drawing><a:blip r:embed="img1"/></w:drawing></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>真实表格数据</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
      );
      zip.file(
        "word/_rels/document.xml.rels",
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="img1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ref.png"/></Relationships>',
      );
      zip.file("word/media/ref.png", embedded);
      const withImage = await parseAttachment(
        "source-with-image.docx",
        await zip.generateAsync({ type: "nodebuffer" }),
      );
      assert.equal(withImage.images?.length, 1);
      assert.equal(withImage.images?.[0].width, 16);
      assert.ok(
        withImage.parts?.some(
          (p) => p.type === "table" && p.rows?.[0]?.[0] === "真实表格数据",
        ),
      );
      assert.ok(
        withImage.parts?.some((p) => p.type === "image" && p.imageIndex === 0),
      );
      const deck = new PptxGenJS();
      deck
        .addSlide()
        .addText("Actual editable source slide", { x: 1, y: 1, w: 7, h: 1 });
      deck.addSlide().addImage({
        data: "image/png;base64," + embedded.toString("base64"),
        x: 1,
        y: 1,
        w: 2,
        h: 1,
      });
      assert.match(
        (
          await parseAttachment(
            "source.pptx",
            Buffer.from(
              (await deck.write({ outputType: "nodebuffer" })) as ArrayBuffer,
            ),
          )
        ).text,
        /Actual editable/,
      );
      assert.match(
        (await parseAttachment("source.pdf", pdfFixture())).text,
        /Isolated parser/,
      );
      const slow = request(endpoint + "/parse?name=slow.txt", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
      });
      slow.on("error", () => {});
      slow.flushHeaders();
      slow.write("hold");
      try {
        await sleep(150);
        assert.equal(
          (await post("queued.txt", Buffer.from("blocked"))).status,
          429,
        );
      } finally {
        slow.destroy();
      }
      await sleep(150);
      assert.equal(
        (await post("after.txt", Buffer.from("lane recovered"))).status,
        200,
      );
      process.env.PARSER_TOKEN = "wrong-token-of-at-least-32-characters";
      await assert.rejects(
        () =>
          parseAttachment(
            "no-fallback.txt",
            Buffer.from("do not parse locally"),
          ),
        /401/,
      );
    } finally {
      for (const [key, v] of [
        ["PARSER_URL", previous.url],
        ["PARSER_TOKEN", previous.token],
      ] as const) {
        if (v === undefined) delete process.env[key];
        else process.env[key] = v;
      }
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
    }
  },
);
test(
  "parser refuses accidental model/database/object-store credentials at startup",
  { timeout: 10000 },
  async () => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/parser-server.ts"],
      {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          PARSER_TOKEN: token,
          MODEL_API_KEY: "test-only-not-real",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let logs = "";
    child.stderr!.on("data", (b) => (logs += b));
    const [code] = await once(child, "exit");
    assert.notEqual(code, 0);
    assert.match(logs, /禁止持有/);
  },
);
test(
  "remote parser responses reject redirects, changed source, unknown fields and forged image metadata",
  { timeout: 10000 },
  async () => {
    const bytes = Buffer.from("source");
    const good = {
      kind: "text",
      text: "source",
      mime: "text/plain",
      warnings: [],
      mode: "extracted",
      contentHash: createHash("sha256").update(bytes).digest("hex"),
      parts: [],
    };
    let response: any = good,
      redirect = false;
    const service = createServer((_req, res) => {
      if (redirect) {
        res.writeHead(302, { location: "/other" });
        res.end();
      } else {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(response));
      }
    });
    await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
    const prior = {
      url: process.env.PARSER_URL,
      token: process.env.PARSER_TOKEN,
    };
    process.env.PARSER_URL =
      "http://127.0.0.1:" + (service.address() as { port: number }).port;
    process.env.PARSER_TOKEN = token;
    try {
      assert.equal((await parseAttachment("a.txt", bytes)).text, "source");
      response = { ...good, contentHash: "0".repeat(64) };
      await assert.rejects(() => parseAttachment("a.txt", bytes), /哈希/);
      response = { ...good, objectKey: "private/key" };
      await assert.rejects(() => parseAttachment("a.txt", bytes));
      response = {
        ...good,
        parts: [{ type: "image", imageIndex: 0, source: { part: "a.txt" } }],
      };
      await assert.rejects(() => parseAttachment("a.txt", bytes), /引用/);
      const png = await sharp({
        create: { width: 2, height: 2, channels: 3, background: "#fff" },
      })
        .png()
        .toBuffer();
      response = {
        ...good,
        images: [
          {
            mime: "image/png",
            contentHash: createHash("sha256").update(png).digest("hex"),
            width: 3,
            height: 2,
            source: { part: "a.txt" },
            base64: png.toString("base64"),
          },
        ],
      };
      await assert.rejects(() => parseAttachment("a.txt", bytes), /尺寸/);
      redirect = true;
      await assert.rejects(() => parseAttachment("a.txt", bytes));
    } finally {
      for (const [key, v] of [
        ["PARSER_URL", prior.url],
        ["PARSER_TOKEN", prior.token],
      ] as const) {
        if (v === undefined) delete process.env[key];
        else process.env[key] = v;
      }
      service.closeAllConnections();
      await new Promise<void>((r) => service.close(() => r()));
    }
  },
);
