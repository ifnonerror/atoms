import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { sourceImageEvidence } from "../src/dsh/source-image-evidence.js";

test("host verifies source figures by exact bytes inside final.pptx", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "forma-source-evidence-"));
  try {
    const source = Buffer.from("original paper figure bytes");
    await writeFile(path.join(directory, "source.png"), source);
    await writeFile(
      path.join(directory, "sources.json"),
      JSON.stringify({
        pdfAssets: [
          { alias: "source-pdf-1", file: "source.png", label: "paper" },
        ],
      }),
    );
    const zip = new JSZip();
    zip.file("ppt/media/image1.png", source);
    const matched = await sourceImageEvidence(
      directory,
      await zip.generateAsync({ type: "nodebuffer" }),
    );
    assert.deepEqual(matched, {
      aliases: ["source-pdf-1"],
      matched: ["source-pdf-1"],
    });

    const unrelated = new JSZip();
    unrelated.file("ppt/media/image1.png", "template-owned image");
    const missing = await sourceImageEvidence(
      directory,
      await unrelated.generateAsync({ type: "nodebuffer" }),
    );
    assert.deepEqual(missing, {
      aliases: ["source-pdf-1"],
      matched: [],
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
