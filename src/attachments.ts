import sharp from "sharp";
import JSZip from "jszip";
import { createHash } from "node:crypto";
import { extractOffice } from "./office-context.js";
import type {
  AttachmentPart,
  EmbeddedImage,
  TemplateDescriptor,
} from "./attachment-context.js";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import path from "node:path";
import { imageSize } from "image-size";
import {
  MAX_EXTRACTED_TEXT_BYTES,
  MAX_EXTRACTED_TEXT_CHARS,
} from "./limits.js";
export type Normalized = {
  kind: "image" | "text" | "pdf";
  text: string;
  warnings: string[];
  pages?: number;
  mime: string;
  mode?: "visual" | "extracted";
  contentHash?: string;
  parts?: AttachmentPart[];
  images?: EmbeddedImage[];
  template?: TemplateDescriptor;
};
const types: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export function detect(name: string, b: Buffer) {
  const ext = path.extname(name).toLowerCase(),
    mime = types[ext];
  if (!mime)
    throw Error("支持 PNG/JPEG/WebP/TXT/MD/PDF/DOCX/PPTX，不支持此格式");
  if (b.length === 0 || b.length > 10 * 1024 * 1024)
    throw Error("附件必须非空且不超过 10MB");
  if (
    mime === "application/pdf" &&
    !b.subarray(0, 5).equals(Buffer.from("%PDF-"))
  )
    throw Error("PDF 文件签名错误");
  if (
    [".docx", ".pptx"].includes(ext) &&
    (b.length < 4 || b.readUInt32LE(0) !== 0x04034b50)
  )
    throw Error("Office 文件签名错误");
  if (
    ext === ".png" &&
    !b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    throw Error("PNG 文件签名错误");
  if (
    [".jpg", ".jpeg"].includes(ext) &&
    !(b[0] === 255 && b[1] === 216 && b[2] === 255)
  )
    throw Error("JPEG 文件签名错误");
  if (
    ext === ".webp" &&
    !(
      b.toString("ascii", 0, 4) === "RIFF" &&
      b.toString("ascii", 8, 12) === "WEBP"
    )
  )
    throw Error("WebP 文件签名错误");
  if (mime.startsWith("image/")) {
    const d = imageSize(new Uint8Array(b));
    if (
      !d.width ||
      !d.height ||
      d.width > 10000 ||
      d.height > 10000 ||
      d.width * d.height > 24000000
    )
      throw Error("图片尺寸超限，最大10000边长/2400万像素");
  }
  return mime;
}
function bounded(s: string) {
  if (
    s.length > MAX_EXTRACTED_TEXT_CHARS ||
    Buffer.byteLength(s, "utf8") > MAX_EXTRACTED_TEXT_BYTES
  )
    throw Error("文档文字超过 1,000,000 字符或约 1.8MB，请拆分文件");
  return s;
}
export async function normalize(name: string, b: Buffer): Promise<Normalized> {
  const normalized = await normalizeContent(name, b);
  return {
    ...normalized,
    mode: normalized.kind === "image" ? "visual" : "extracted",
    contentHash: createHash("sha256").update(b).digest("hex"),
    parts: normalized.parts || [
      { type: "text", text: normalized.text, source: { part: name } },
    ],
  };
}
function pdfVisualScore(ops: { fnArray: number[] }) {
  let images = 0,
    paths = 0;
  for (const fn of ops.fnArray) {
    if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject
    )
      images++;
    else if (fn === OPS.constructPath || fn === OPS.fill || fn === OPS.stroke)
      paths++;
  }
  return images * 1000 + paths;
}
async function renderPdfVisuals(pdf: any, name: string, warnings: string[]) {
  const candidates: { page: number; score: number }[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    try {
      candidates.push({
        page: n,
        score: pdfVisualScore(await page.getOperatorList()),
      });
    } catch {
      candidates.push({ page: n, score: 0 });
    }
  }
  const selected =
    candidates.length <= 8
      ? candidates
      : candidates
          .slice()
          .sort((a, b) => b.score - a.score || a.page - b.page)
          .slice(0, 8)
          .sort((a, b) => a.page - b.page);
  const images: EmbeddedImage[] = [];
  const parts: AttachmentPart[] = [];
  let totalBytes = 0;
  globalThis.DOMMatrix ||= DOMMatrix as any;
  globalThis.ImageData ||= ImageData as any;
  globalThis.Path2D ||= Path2D as any;
  for (const candidate of selected) {
    if (images.length >= 8 || totalBytes >= 8 * 1024 * 1024) break;
    try {
      const page = await pdf.getPage(candidate.page);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(2.5, 1600 / Math.max(1, base.width)),
      });
      const canvas = createCanvas(
        Math.max(1, Math.ceil(viewport.width)),
        Math.max(1, Math.ceil(viewport.height)),
      );
      const context = canvas.getContext("2d");
      await page.render({
        canvasContext: context as any,
        canvas: canvas as any,
        viewport,
      }).promise;
      const source = canvas.toBuffer("image/png");
      let edge = 1280,
        converted;
      do {
        converted = await sharp(source, {
          limitInputPixels: 24000000,
          failOn: "warning",
          animated: false,
        })
          .resize({
            width: edge,
            height: edge,
            fit: "inside",
            withoutEnlargement: true,
          })
          .png()
          .toBuffer({ resolveWithObject: true });
        if (converted.data.length <= 1024 * 1024) break;
        edge = Math.floor(edge * 0.75);
      } while (edge >= 160);
      if (totalBytes + converted.data.length > 8 * 1024 * 1024) break;
      const stats = await sharp(converted.data).stats();
      if (stats.channels.every((channel) => channel.stdev < 0.5)) continue;
      totalBytes += converted.data.length;
      const imageIndex = images.length;
      images.push({
        mime: "image/png",
        contentHash: createHash("sha256").update(converted.data).digest("hex"),
        width: converted.info.width,
        height: converted.info.height,
        source: { part: name, page: candidate.page },
        base64: converted.data.toString("base64"),
      });
      parts.push({
        type: "image",
        imageIndex,
        source: { part: name, page: candidate.page },
      });
    } catch {
      warnings.push(`PDF第${candidate.page}页图像渲染失败，已保留该页文字`);
    }
  }
  return { images, parts };
}
async function normalizeContent(name: string, b: Buffer): Promise<Normalized> {
  const mime = detect(name, b),
    ext = path.extname(name).toLowerCase();
  if (mime.startsWith("image/")) {
    // Header dimensions are not proof the pixels can be safely decoded.
    await sharp(b, {
      limitInputPixels: 24000000,
      failOn: "warning",
      animated: false,
    }).stats();
    return { kind: "image", text: "用户提供的视觉参考图", mime, warnings: [] };
  }
  if ([".txt", ".md"].includes(ext)) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(b);
    return { kind: "text", text: bounded(text), mime, warnings: [] };
  }
  if (ext === ".pdf") {
    const loading = getDocument({
      data: new Uint8Array(b),
      useSystemFonts: true,
    });
    try {
      const pdf = await loading.promise;
      if (pdf.numPages > 40) throw Error("PDF 最多支持 40 页");
      const pages = [];
      const parts: AttachmentPart[] = [];
      const warnings = [
        "已提取文字，并把包含图表/图像的PDF页面渲染为原始页面图片；复杂矢量图不会重新编辑",
      ];
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        const pageText = content.items.map((x: any) => x.str || "").join(" ");
        pages.push(`[第 ${n} 页]\n` + pageText);
        parts.push({
          type: "text",
          text: pageText,
          source: { part: name, page: n },
        });
      }
      const text = bounded(pages.join("\n\n"));
      const visuals = await renderPdfVisuals(pdf, name, warnings);
      parts.push(...visuals.parts);
      if (
        text.replace(/\[第 \d+ 页\]/g, "").trim().length < 10 &&
        visuals.images.length === 0
      )
        throw Error(
          "此 PDF 可能是扫描件或空白页面，无法读取文字，也未渲染出图表或图像",
        );
      if (visuals.images.length)
        warnings.push(
          "PDF页面图片作为可引用的原始图像资产；生成幻灯片时应优先引用，不要用CSS或SVG仿画",
        );
      return {
        kind: "pdf",
        text,
        mime,
        pages: pdf.numPages,
        parts,
        images: visuals.images,
        warnings,
      };
    } finally {
      await loading.destroy();
    }
  }
  const zip = await JSZip.loadAsync(b);
  const entries = Object.values(zip.files);
  if (entries.length > 1500) throw Error("Office 压缩包文件数超限");
  let total = 0;
  for (const e of entries) {
    const original = (e as any).unsafeOriginalName || e.name;
    if (
      [e.name, original].some(
        (name: string) =>
          name.split("/").includes("..") ||
          name.startsWith("/") ||
          name.includes("\\") ||
          /^[A-Za-z]:/.test(name),
      )
    )
      throw Error("Office 压缩包路径不安全");
    const size = (e as any)._data?.uncompressedSize || 0;
    total += size;
    if (size > 15 * 1024 * 1024 || total > 40 * 1024 * 1024)
      throw Error("Office 解压大小超限");
  }
  const office = await extractOffice(zip, ext === ".docx" ? "docx" : "pptx");
  return { kind: "text", mime, ...office };
}
