import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import JSZip from "jszip";
import sharp from "sharp";
import { normalize } from "../src/attachments.js";
import { NormalizedAttachment } from "../src/parser-contract.js";

async function office(images: Buffer[], kind = "pptx", repeat = false) {
  const zip = new JSZip();
  const base = kind === "pptx" ? "ppt/slides/slide1.xml" : "word/document.xml";
  const relbase =
    kind === "pptx"
      ? "ppt/slides/_rels/slide1.xml.rels"
      : "word/_rels/document.xml.rels";
  const refs =
    images.map((_, i) => `<a:blip r:embed="img${i}"/>`).join("") +
    (repeat ? '<a:blip r:embed="img0"/>' : "");
  const paragraph = `<a:p><a:r><a:t>正文不能因图片预算丢失</a:t></a:r>${refs}</a:p>`;
  zip.file(
    base,
    kind === "pptx"
      ? `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r">${paragraph}</p:sld>`
      : `<w:document xmlns:w="w" xmlns:a="a" xmlns:r="r"><w:body>${paragraph}</w:body></w:document>`,
  );
  zip.file(
    relbase,
    `<Relationships>${images.map((_, i) => `<Relationship Id="img${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${kind === "pptx" ? "../media/" : "media/"}image${i}.jpg"/>`).join("")}${kind === "pptx" ? '<Relationship Id="notes" Type="x/notesSlide" Target="../notesSlides/notesSlide1.xml"/>' : ""}</Relationships>`,
  );
  images.forEach((b, i) =>
    zip.file(`${kind === "pptx" ? "ppt" : "word"}/media/image${i}.jpg`, b),
  );
  if (kind === "pptx") {
    zip.file(
      "ppt/presentation.xml",
      '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst></p:presentation>',
    );
    zip.file(
      "ppt/_rels/presentation.xml.rels",
      '<Relationships><Relationship Id="s1" Type="x/slide" Target="slides/slide1.xml"/></Relationships>',
    );
    zip.file(
      "ppt/notesSlides/notesSlide1.xml",
      '<p:notes xmlns:p="p" xmlns:a="a"><p:sp><p:txBody><a:p><a:r><a:t>讲者备注保留</a:t></a:r></a:p></p:txBody></p:sp></p:notes>',
    );
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
test("PPTX compressed photos previously exceeding 8MB PNG now produce bounded references and retain text/notes", async () => {
  const photo = await sharp(randomBytes(1400 * 1400 * 3), {
    raw: { width: 1400, height: 1400, channels: 3 },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
  const originalPng = await sharp(photo).png().toBuffer();
  assert.ok(
    originalPng.length * 3 > 8 * 1024 * 1024,
    "fixture reproduces original PNG expansion bug",
  );
  const bytes = await office([photo, photo, photo], "pptx", true);
  assert.ok(bytes.length < 10 * 1024 * 1024);
  const result = await normalize("photos.pptx", bytes);
  assert.equal(result.images?.length, 3);
  assert.match(result.text, /正文不能因图片预算丢失/);
  assert.match(result.text, /讲者备注保留/);
  assert.equal(
    result.contentHash,
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.equal(result.parts?.filter((p) => p.type === "image").length, 4);
  for (const image of result.images!) {
    assert.ok(image.width <= 1280 && image.height <= 1280);
    assert.ok(Buffer.from(image.base64!, "base64").length <= 1024 * 1024);
  }
  assert.match(result.warnings.join(" "), /参考图/);
  NormalizedAttachment.parse(result);
});
test("PPTX and DOCX with more than 8 images degrade explicitly instead of rejecting the document", async () => {
  const photo = await sharp({
    create: { width: 20, height: 20, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  for (const kind of ["pptx", "docx"]) {
    const result = await normalize(
      `many.${kind}`,
      await office(Array(10).fill(photo), kind, true),
    );
    assert.equal(result.images?.length, 8);
    assert.equal(result.parts?.filter((p) => p.type === "image").length, 9);
    assert.match(result.text, /正文不能因图片预算丢失/);
    assert.match(result.warnings.join(" "), /已跳过2张/);
    NormalizedAttachment.parse(result);
  }
});
test("corrupt supported image still fails rather than being silently ignored", async () => {
  const bytes = await office([Buffer.from("not an image")]);
  await assert.rejects(() => normalize("broken.pptx", bytes));
});
