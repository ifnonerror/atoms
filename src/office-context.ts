import JSZip from "jszip";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import sharp from "sharp";
import { createHash } from "node:crypto";
import path from "node:path";
import type {
  AttachmentPart,
  EmbeddedImage,
  SourceLocation,
  TemplateDescriptor,
} from "./attachment-context.js";
import { MAX_EXTRACTED_TEXT_CHARS } from "./limits.js";
const parser = new XMLParser({
  ignoreAttributes: false,
  preserveOrder: true,
  removeNSPrefix: false,
  parseTagValue: false,
  trimValues: false,
  processEntities: true,
  htmlEntities: false,
});
type Node = Record<string, any>;
function parse(xml: string): Node[] {
  if (
    Buffer.byteLength(xml) > 4 * 1024 * 1024 ||
    /<!DOCTYPE|<!ENTITY/i.test(xml)
  )
    throw Error("Office XML超过限制或包含不允许的实体声明");
  if (XMLValidator.validate(xml) !== true) throw Error("Office XML结构损坏");
  const local = (tree: Node[], depth = 0): Node[] => {
    if (depth > 80) throw Error("Office XML嵌套过深");
    return tree.map((node) =>
      Object.fromEntries(
        Object.entries(node).map(([key, value]) =>
          key === ":@"
            ? [key, value]
            : [
                key.split(":").pop()!,
                Array.isArray(value) ? local(value, depth + 1) : value,
              ],
        ),
      ),
    );
  };
  return local(parser.parse(xml));
}
function nodes(tree: Node[], tag: string, depth = 0): Node[] {
  if (depth > 80) throw Error("Office XML嵌套过深");
  const out: Node[] = [];
  for (const n of tree)
    for (const [key, children] of Object.entries(n)) {
      if (key === tag) out.push(n);
      if (Array.isArray(children)) out.push(...nodes(children, tag, depth + 1));
    }
  return out;
}
function text(tree: Node[]): string {
  return nodes(tree, "t")
    .map((n) => (n.t as Node[]).map((x) => x["#text"] ?? "").join(""))
    .join("");
}
function paragraphs(tree: Node[]): string {
  return nodes(tree, "p")
    .map((n) => text(n.p))
    .filter(Boolean)
    .join("\n");
}
function relationshipPath(part: string) {
  return path.posix.join(
    path.posix.dirname(part),
    "_rels",
    path.posix.basename(part) + ".rels",
  );
}
function colorFromTheme(xml: string, name: string) {
  const block = xml.match(
    new RegExp(`<a:${name}[^>]*>([\\s\\S]*?)<\\/a:${name}>`),
  )?.[1];
  const value =
    block?.match(/<a:srgbClr\s+val="([A-Fa-f0-9]{6})"/)?.[1] ||
    block?.match(/<a:sysClr\b[^>]*lastClr="([A-Fa-f0-9]{6})"/)?.[1];
  return value ? "#" + value.toUpperCase() : undefined;
}
function fontFromTheme(xml: string, name: "majorFont" | "minorFont") {
  const block = xml.match(
    new RegExp(`<a:${name}>([\\s\\S]*?)<\\/a:${name}>`),
  )?.[1];
  const font = block?.match(/<a:latin\s+typeface="([^"]+)"/)?.[1];
  return font && !font.startsWith("+") ? font.slice(0, 100) : undefined;
}
async function extractPptTemplate(
  zip: JSZip,
  warnings: string[],
): Promise<TemplateDescriptor | undefined> {
  const themeEntry = zip.file("ppt/theme/theme1.xml");
  if (!themeEntry) return undefined;
  const themeXml = await themeEntry.async("string");
  const themeName =
    themeXml.match(/<a:theme\b[^>]*name="([^"]+)"/)?.[1] || "演示模板";
  const background = colorFromTheme(themeXml, "lt1") || "#FFFFFF";
  const foreground = colorFromTheme(themeXml, "dk1") || "#111111";
  const accent = colorFromTheme(themeXml, "accent1") || "#2563EB";
  const headingFont = fontFromTheme(themeXml, "majorFont");
  const bodyFont = fontFromTheme(themeXml, "minorFont");

  let slideWidth = 12_192_000,
    slideHeight = 6_858_000;
  const presentation = zip.file("ppt/presentation.xml");
  if (presentation) {
    const size = nodes(parse(await presentation.async("string")), "sldSz")[0]?.[
      ":@"
    ];
    slideWidth = Number(size?.["@_cx"] || slideWidth);
    slideHeight = Number(size?.["@_cy"] || slideHeight);
  }
  const layouts: TemplateDescriptor["layouts"] = [];
  const layoutFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .slice(0, 50);
  for (const part of layoutFiles) {
    const tree = parse(await zip.file(part)!.async("string"));
    const cSld = nodes(tree, "cSld")[0]?.[":@"];
    const name =
      cSld?.["@_name"] || part.match(/slideLayout(\d+)\.xml$/)?.[1] || "版式";
    const placeholders: TemplateDescriptor["layouts"][number]["placeholders"] =
      [];
    for (const shape of nodes(tree, "sp")) {
      const ph = nodes(shape.sp, "ph")[0]?.[":@"];
      const off = nodes(shape.sp, "off")[0]?.[":@"];
      const ext = nodes(shape.sp, "ext")[0]?.[":@"];
      if (!ph || !off || !ext) continue;
      const x = Number(off["@_x"]),
        y = Number(off["@_y"]),
        w = Number(ext["@_cx"]),
        h = Number(ext["@_cy"]);
      if (![x, y, w, h].every(Number.isFinite)) continue;
      placeholders.push({
        type: String(ph["@_type"] || ph["@_idx"] || "body").slice(0, 80),
        x: Math.max(0, Math.min(1, x / slideWidth)),
        y: Math.max(0, Math.min(1, y / slideHeight)),
        w: Math.max(0, Math.min(1, w / slideWidth)),
        h: Math.max(0, Math.min(1, h / slideHeight)),
      });
      if (placeholders.length >= 30) break;
    }
    layouts.push({ name: String(name).slice(0, 160), placeholders });
  }
  warnings.push(
    `已提取PPT模板主题“${themeName}”、字体和${layouts.length}个版式占位信息；输出会沿用主题色和字体，复杂母版效果仍由受控版式近似`,
  );
  return {
    theme: {
      name: `PPT模板 · ${String(themeName).slice(0, 140)}`,
      background,
      foreground,
      accent,
      ...(headingFont ? { headingFont } : {}),
      ...(bodyFont ? { bodyFont } : {}),
    },
    layouts,
  };
}
async function relationships(zip: JSZip, part: string) {
  const entry = zip.file(relationshipPath(part));
  const result = new Map<
    string,
    { type: string; target: string; external: boolean }
  >();
  if (!entry) return result;
  for (const node of nodes(
    parse(await entry.async("string")),
    "Relationship",
  )) {
    const a = node[":@"] || {};
    const id = a["@_Id"],
      target = a["@_Target"],
      type = a["@_Type"];
    if (!id || !target || !type || result.has(id))
      throw Error("Office关系不完整或重复");
    const external = a["@_TargetMode"] === "External";
    const normalized = path.posix.normalize(
      target.startsWith("/")
        ? target.slice(1)
        : path.posix.join(path.posix.dirname(part), target),
    );
    if (
      !external &&
      (normalized.startsWith("../") ||
        normalized.includes("\\") ||
        /^[A-Za-z][A-Za-z0-9+.-]*:/.test(normalized))
    )
      throw Error("Office关系目标不安全");
    result.set(id, { type, target: normalized, external });
  }
  return result;
}

/** Content extraction, not a document renderer. Never follows remote relationships. */
export async function extractOffice(zip: JSZip, kind: "docx" | "pptx") {
  const parts: AttachmentPart[] = [],
    images: EmbeddedImage[] = [],
    warnings: string[] = [];
  let template: TemplateDescriptor | undefined;
  let imageBytes = 0;
  const seenImages = new Map<string, number>();
  const skippedImages = new Set<string>();
  let budgetSkipped = 0;
  // Model-context references, not full-resolution copies of the user's originals.
  const maxImageBytes = 1024 * 1024;
  const maxTotalImageBytes = 8 * maxImageBytes;
  const imageRefs = async (
    tree: Node[],
    part: string,
    source: SourceLocation,
  ) => {
    const rels = await relationships(zip, part);
    for (const node of nodes(tree, "blip")) {
      const attrs = node[":@"] || {};
      const rid = attrs["@_r:embed"] || attrs["@_r:link"];
      const rel = rels.get(rid);
      if (!rel || rel.external) {
        warnings.push("忽略外部或缺失的图片引用");
        continue;
      }
      if (!rel.type.endsWith("/image")) throw Error("图片关系类型不正确");
      let index = seenImages.get(rel.target);
      if (index === undefined) {
        const file = zip.file(rel.target);
        if (!file) throw Error("Office内嵌图片缺失");
        if (skippedImages.has(rel.target)) continue;
        if (images.length >= 8) {
          skippedImages.add(rel.target);
          budgetSkipped++;
          continue;
        }
        if (!/\.(png|jpe?g|webp)$/i.test(rel.target)) {
          warnings.push("忽略不支持的内嵌图片格式（仅PNG/JPEG/WebP）");
          skippedImages.add(rel.target);
          continue;
        }
        const input = await file.async("nodebuffer");
        const pipeline = sharp(input, {
          limitInputPixels: 24000000,
          failOn: "warning",
          animated: false,
        }).rotate();
        const budget = Math.min(maxImageBytes, maxTotalImageBytes - imageBytes);
        let edge = 1280;
        let converted;
        do {
          converted = await pipeline
            .clone()
            .resize({
              width: edge,
              height: edge,
              fit: "inside",
              withoutEnlargement: true,
            })
            .png()
            .toBuffer({ resolveWithObject: true });
          if (converted.data.length <= budget) break;
          edge = Math.floor(edge * 0.75);
        } while (edge >= 128);
        if (converted.data.length > budget) {
          skippedImages.add(rel.target);
          budgetSkipped++;
          continue;
        }
        warnings.push(
          "内嵌图片作为参考图提取（最长边1280px、每张最多1MB）；必要时缩小，原始附件未改动",
        );
        imageBytes += converted.data.length;
        index = images.length;
        images.push({
          mime: "image/png",
          contentHash: createHash("sha256")
            .update(converted.data)
            .digest("hex"),
          width: converted.info.width,
          height: converted.info.height,
          source,
          base64: converted.data.toString("base64"),
        });
        seenImages.set(rel.target, index);
      }
      parts.push({ type: "image", imageIndex: index, source });
    }
  };
  if (kind === "docx") {
    const part = "word/document.xml",
      entry = zip.file(part);
    if (!entry) throw Error("不是有效的DOCX");
    const tree = parse(await entry.async("string"));
    const body = nodes(tree, "body")[0]?.body;
    if (!body) throw Error("DOCX缺少正文");
    let paragraph = 0,
      table = 0;
    for (const child of body) {
      if (child.p) {
        const source = { part, paragraph: ++paragraph };
        const value = text(child.p);
        if (value) parts.push({ type: "text", text: value, source });
        await imageRefs(child.p, part, source);
      } else if (child.tbl) {
        const source = { part, table: ++table };
        const rows = nodes(child.tbl, "tr").map((r) =>
          (r.tr as Node[]).filter((c) => c.tc).map((c) => paragraphs(c.tc)),
        );
        parts.push({
          type: "table",
          rows,
          text: rows.map((r) => r.join(" | ")).join("\n"),
          source,
        });
        await imageRefs(child.tbl, part, source);
      }
    }
    warnings.push(
      "已提取正文段落、基础表格和支持的内嵌图片；原排版、页眉页脚和复杂对象未还原",
    );
  } else {
    const part = "ppt/presentation.xml",
      entry = zip.file(part);
    if (!entry) throw Error("PPTX缺少演示文稿索引");
    const rels = await relationships(zip, part);
    const ids = nodes(parse(await entry.async("string")), "sldId");
    if (!ids.length || ids.length > 30) throw Error("PPTX需要1至30页");
    template = await extractPptTemplate(zip, warnings);
    for (const masterPart of Object.keys(zip.files).filter((name) =>
      /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(name),
    )) {
      await imageRefs(
        parse(await zip.file(masterPart)!.async("string")),
        masterPart,
        {
          part: masterPart,
        },
      );
    }
    for (const layoutPart of Object.keys(zip.files).filter((name) =>
      /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(name),
    )) {
      await imageRefs(
        parse(await zip.file(layoutPart)!.async("string")),
        layoutPart,
        {
          part: layoutPart,
        },
      );
    }
    const seenSlides = new Set<string>();
    for (let i = 0; i < ids.length; i++) {
      const rid = ids[i][":@"]?.["@_r:id"],
        rel = rels.get(rid);
      if (
        !rel ||
        rel.external ||
        !rel.type.endsWith("/slide") ||
        !zip.file(rel.target) ||
        seenSlides.has(rel.target)
      )
        throw Error("PPTX页面关系无效或重复");
      seenSlides.add(rel.target);
      const source = {
        part: rel.target,
        page: i + 1,
        slideId: ids[i][":@"]?.["@_id"],
      };
      const tree = parse(await zip.file(rel.target)!.async("string"));
      parts.push({ type: "text", text: paragraphs(tree), source });
      await imageRefs(tree, rel.target, source);
      const pageRels = await relationships(zip, rel.target);
      for (const note of pageRels.values())
        if (!note.external && note.type.endsWith("/notesSlide")) {
          const notes = zip.file(note.target);
          if (!notes) throw Error("PPTX备注关系缺失");
          const noteTree = parse(await notes.async("string"));
          const content = nodes(noteTree, "sp")
            .filter(
              (shape) =>
                !nodes(shape.sp, "ph").some((ph) =>
                  ["sldNum", "dt", "hdr", "ftr"].includes(ph[":@"]?.["@_type"]),
                ),
            )
            .map((shape) => paragraphs(shape.sp))
            .filter(Boolean)
            .join("\n");
          if (content)
            parts.push({
              type: "notes",
              text: content,
              source: { ...source, part: note.target },
            });
        }
    }
    warnings.push(
      "按页面顺序提取文字、可获取备注和支持的内嵌图片；页面布局、图表、母版及动画未还原",
    );
  }
  if (budgetSkipped)
    warnings.push(
      `图片上下文最多8张、合计8MB；已跳过${budgetSkipped}张额外图片，文字及可获取备注仍正常提取`,
    );
  if (!parts.some((p) => p.text?.trim() || p.type === "image"))
    throw Error("文档未提取到可读取内容");
  const combined = parts
    .filter((p) => p.text)
    .map(
      (p) =>
        `[${p.source.page ? `幻灯片 ${p.source.page}` : p.source.table ? `表格 ${p.source.table}` : `段落 ${p.source.paragraph}`}${p.type === "notes" ? " 备注" : ""}]\n${p.text}`,
    )
    .join("\n\n");
  if (combined.length > MAX_EXTRACTED_TEXT_CHARS || parts.length > 4000)
    throw Error("Office文字或内容块数量超限，请拆分文件");
  return {
    text: combined,
    parts,
    images,
    ...(template ? { template } : {}),
    warnings: [...new Set(warnings)],
    pages: kind === "pptx" ? seenPageCount(parts) : undefined,
  };
}
function seenPageCount(parts: AttachmentPart[]) {
  return new Set(parts.map((p) => p.source.page).filter(Boolean)).size;
}
