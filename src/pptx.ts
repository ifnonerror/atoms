import { checkPptxPackage } from "./pptx-package.js";
import sharp from "sharp";
import PptxGenJS from "pptxgenjs";
import { imageSize } from "image-size";
import { get } from "./store.js";
import { query } from "./db.js";
import { layoutSlide, checkDeckLayout, SLIDE_LINE_HEIGHT } from "./layout.js";
import type { DeckData } from "./schema.js";
export async function exportPptx(deck: DeckData, projectId: string) {
  checkDeckLayout(deck);
  const p = new PptxGenJS();
  p.layout = "LAYOUT_WIDE";
  p.author = "Atoms Workbench";
  p.subject = "Presentation created with Forma";
  p.title = deck.title;
  p.theme = {
    headFontFace: deck.theme.headingFont || "Microsoft YaHei",
    bodyFontFace: deck.theme.bodyFont || "Microsoft YaHei",
  };
  for (let i = 0; i < deck.slides.length; i++) {
    const slide = p.addSlide();
    for (const b of layoutSlide(deck, i)) {
      const box = { x: b.x / 96, y: b.y / 96, w: b.w / 96, h: b.h / 96 };
      if (b.type === "shape")
        slide.addShape(p.ShapeType.rect, {
          ...box,
          line: { transparency: 100 },
          fill: { color: b.fill!.slice(1) },
        });
      if (b.type === "text")
        slide.addText(b.text!, {
          ...box,
          fontFace:
            b.field === "title"
              ? deck.theme.headingFont ||
                deck.theme.bodyFont ||
                "Microsoft YaHei"
              : deck.theme.bodyFont || "Microsoft YaHei",
          fontSize: b.fontSize! * 0.75,
          color: b.color!.slice(1),
          bold: b.bold,
          margin: 0,
          breakLine: false,
          paraSpaceAfterPt: 0,
          lineSpacingMultiple: SLIDE_LINE_HEIGHT,
          valign: "top",
        } as any);
      if (b.type === "image") {
        const row = (
          await query(
            "SELECT object_key,mime FROM attachments WHERE id=$1 AND project_id=$2 AND status=$3",
            [b.imageId, projectId, "ready"],
          )
        ).rows[0];
        if (!row?.mime.startsWith("image/"))
          throw Error("幻灯片图片资源不存在");
        // Office support for WebP differs; embed oriented PNG for every source format.
        const bytes = await sharp(await get(row.object_key), {
          limitInputPixels: 24000000,
          failOn: "warning",
          animated: false,
        })
          .rotate()
          .png()
          .toBuffer();
        const dims = imageSize(new Uint8Array(bytes)),
          scale = Math.min(box.w / dims.width!, box.h / dims.height!),
          w = dims.width! * scale,
          h = dims.height! * scale;
        slide.addImage({
          data: `data:image/png;base64,${bytes.toString("base64")}`,
          x: box.x + (box.w - w) / 2,
          y: box.y + (box.h - h) / 2,
          w,
          h,
        });
      }
    }
    if (deck.slides[i].notes) slide.addNotes(deck.slides[i].notes!);
  }
  const bytes = Buffer.from(
    (await p.write({ outputType: "nodebuffer" })) as Buffer,
  );
  await checkPptxPackage(bytes, deck.slides.length);
  return bytes;
}
