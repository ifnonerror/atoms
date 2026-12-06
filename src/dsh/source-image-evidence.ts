import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

export type SourceImageEvidence = {
  aliases: string[];
  matched: string[];
};

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Prove that source figures survive into final.pptx, rather than trusting plan text. */
export async function sourceImageEvidence(
  directory: string,
  pptx: Buffer,
): Promise<SourceImageEvidence> {
  const root = path.resolve(directory);
  const manifest = JSON.parse(
    await readFile(path.join(root, "sources.json"), "utf8"),
  );
  const assets = [
    ...(Array.isArray(manifest.pdfAssets) ? manifest.pdfAssets : []),
    ...(Array.isArray(manifest.imageAssets) ? manifest.imageAssets : []),
  ].filter(
    (asset: any) =>
      typeof asset?.alias === "string" && typeof asset?.file === "string",
  );
  if (!assets.length) return { aliases: [], matched: [] };
  const archive = await JSZip.loadAsync(pptx);
  const media = new Set<string>();
  for (const [name, file] of Object.entries(archive.files)) {
    if (!/^ppt\/media\/[^/]+$/i.test(name) || file.dir) continue;
    media.add(sha256(await file.async("nodebuffer")));
  }
  const matched: string[] = [];
  for (const asset of assets) {
    const file = path.resolve(root, asset.file);
    if (!file.startsWith(root + path.sep)) continue;
    if (media.has(sha256(await readFile(file)))) matched.push(asset.alias);
  }
  return {
    aliases: assets.map((asset: any) => String(asset.alias)),
    matched,
  };
}
