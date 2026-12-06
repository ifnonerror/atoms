import JSZip from "jszip";

/** Sanity checks for our own exporter output; not a general OOXML or visual validator. */
export async function checkPptxPackage(bytes: Buffer, expectedSlides: number) {
  if (bytes.length > 48 * 1024 * 1024) throw Error("PPTX文件超过48MB导出限制");
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  for (const required of [
    "[Content_Types].xml",
    "_rels/.rels",
    "ppt/presentation.xml",
    "ppt/_rels/presentation.xml.rels",
  ])
    if (!zip.file(required)) throw Error("PPTX缺少必要结构：" + required);
  const files = Object.keys(zip.files).filter((name) => !zip.files[name].dir);
  const slides = files.filter((name) =>
    /^ppt\/slides\/slide[1-9]\d*\.xml$/.test(name),
  );
  if (slides.length !== expectedSlides) throw Error("PPTX页数与保存版本不一致");
  const presentation = await zip.file("ppt/presentation.xml")!.async("string");
  const ids = [
    ...presentation.matchAll(/<p:sldId\s[^>]*r:id="([^"]+)"[^>]*\/?>/g),
  ].map((m) => m[1]);
  if (ids.length !== expectedSlides || new Set(ids).size !== ids.length)
    throw Error("PPTX页面索引不完整");
  const relationships = await zip
    .file("ppt/_rels/presentation.xml.rels")!
    .async("string");
  const targets = new Map<string, string>();
  for (const match of relationships.matchAll(/<Relationship\s[^>]*\/?>/g)) {
    const attrs = Object.fromEntries(
      [...match[0].matchAll(/([A-Za-z]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
    );
    if (attrs.Type?.endsWith("/slide")) targets.set(attrs.Id, attrs.Target);
  }
  for (let i = 0; i < expectedSlides; i++) {
    if (targets.get(ids[i]) !== `slides/slide${i + 1}.xml`)
      throw Error("PPTX页面顺序或引用异常");
    const xml = await zip.file(`ppt/slides/slide${i + 1}.xml`)!.async("string");
    if (!xml.includes("<p:sld ") || !xml.includes("<a:t>"))
      throw Error("PPTX页面缺少原生可编辑文字");
  }
  // The controlled exporter has no reason to create remote references or macros.
  for (const name of files) {
    if (/vbaProject|activeX/i.test(name))
      throw Error("PPTX包含不允许的活动内容");
    if (
      name.endsWith(".rels") &&
      /TargetMode="External"/i.test(await zip.file(name)!.async("string"))
    )
      throw Error("PPTX包含不允许的外部引用");
  }
  return { slides: expectedSlides, editableText: true };
}
