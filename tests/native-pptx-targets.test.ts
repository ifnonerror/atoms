import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import JSZip from "jszip";
import sharp from "sharp";
import {
  extractNativePptxPicture,
  inspectNativePptxGeometry,
  normaliseNativePptxGeometry,
} from "../src/native-pptx-targets.js";

const run = promisify(execFile);

test("native PPT helper exposes successful CLI help for agent recovery", async () => {
  const { stdout } = await run(
    process.platform === "win32" ? "python.exe" : "python3",
    [path.resolve("scripts/pptx_native.py"), "--help"],
    { cwd: process.cwd(), windowsHide: true },
  );
  assert.match(stdout, /Usage:/);
  assert.match(stdout, /pptx_native\.py build/);
  assert.match(stdout, /pptx_native\.py validate/);
});

test("native target normalisation rejects shifted or duplicate geometry", () => {
  const valid = normaliseNativePptxGeometry(
    {
      aspectRatio: 16 / 9,
      slides: [
        {
          targets: [
            {
              field: "title",
              x: 3,
              y: 4,
              w: 90,
              h: 20,
              fontSizeCqw: 4,
              textAlign: "center",
              verticalAnchor: "middle",
              paddingLeftCqw: 1,
              paddingRightCqw: 1,
              paddingTopCqw: 0.5,
              paddingBottomCqw: 0.5,
              rotation: 0,
            },
          ],
        },
      ],
    },
    ["slide-1"],
  );
  assert.equal(valid.slides[0].slideId, "slide-1");
  const firstTarget = valid.slides[0].targets[0];
  assert.notEqual(firstTarget.kind, "image");
  if (firstTarget.kind === "image") assert.fail("expected a text target");
  assert.equal(firstTarget.fontSizeCqw, 4);
  assert.throws(
    () =>
      normaliseNativePptxGeometry(
        {
          aspectRatio: 16 / 9,
          slides: [
            {
              targets: [
                { field: "title", x: 90, y: 0, w: 20, h: 20 },
              ],
            },
          ],
        },
        ["slide-1"],
      ),
    /超出页面/,
  );
  assert.throws(
    () =>
      normaliseNativePptxGeometry(
        {
          aspectRatio: 16 / 9,
          slides: [
            {
              targets: [
                { field: "title", x: 0, y: 0, w: 10, h: 10 },
                { field: "title", x: 20, y: 0, w: 10, h: 10 },
              ],
            },
          ],
        },
        ["slide-1"],
      ),
    /重复/,
  );
});

test("inspectNativePptxGeometry reads actual PowerPoint text shape bounds", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "forma-target-test-"));
  try {
    const template = path.join(directory, "template.pptx");
    const plan = path.join(directory, "plan.json");
    const sources = path.join(directory, "sources.json");
    const output = path.join(directory, "output.pptx");
    const image = path.join(directory, "assets", "fixture.png");
    await mkdir(path.dirname(image), { recursive: true });
    await writeFile(
      image,
      await sharp({
        create: {
          width: 320,
          height: 180,
          channels: 3,
          background: "#3b82f6",
        },
      })
        .png()
        .toBuffer(),
    );
    await run(
      process.platform === "win32" ? "python.exe" : "python3",
      [path.resolve("scripts/pptx_native.py"), "create-template", template],
      { cwd: process.cwd(), windowsHide: true },
    );
    await writeFile(
      plan,
      JSON.stringify({
        title: "Geometry fixture",
        slides: [
          {
            layout: "cover",
            title: "Centered cover title",
            subtitle: ["Cover subtitle"],
          },
          {
            layout: "content",
            title: "Body slide",
            body: ["First point", "Second point"],
            image: "source-image-1",
          },
        ],
      }),
    );
    await writeFile(
      sources,
      JSON.stringify({
        pdfAssets: [
          {
            alias: "source-image-1",
            file: image,
          },
        ],
      }),
    );
    await run(
      process.platform === "win32" ? "python.exe" : "python3",
      [
        path.resolve("scripts/pptx_native.py"),
        "build",
        template,
        plan,
        sources,
        output,
      ],
      { cwd: process.cwd(), windowsHide: true },
    );
    const geometry = await inspectNativePptxGeometry(
      await readFile(output),
      ["slide-1", "slide-2"],
    );
    const textless = path.join(directory, "textless.pptx");
    await run(
      process.platform === "win32" ? "python.exe" : "python3",
      [
        path.resolve("scripts/pptx_native.py"),
        "create-textless",
        output,
        textless,
      ],
      { cwd: process.cwd(), windowsHide: true },
    );
    assert.ok((await readFile(textless)).length > 4096);
    assert.ok(Math.abs(geometry.aspectRatio - 16 / 9) < 0.001);
    assert.deepEqual(
      geometry.slides.map((slide) =>
        slide.targets.map((target) => target.field),
      ),
      [
        ["title", "body"],
        ["title", "body", "picture.0"],
      ],
    );
    assert.ok(
      geometry.slides[0].targets.every(
        (target) => target.x + target.w <= 100 && target.y + target.h <= 100,
      ),
    );
    assert.ok(
      geometry.slides[0].targets.some(
        (target) =>
          target.kind !== "image" && (target.fontSizeCqw || 0) > 0,
      ),
    );
    assert.ok(
      geometry.slides[1].targets.some(
        (target) => target.kind === "image" && target.field === "picture.0",
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("native picture replacement changes only the selected image bytes", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "forma-picture-test-"));
  const python = process.platform === "win32" ? "python.exe" : "python3";
  try {
    const template = path.join(directory, "template.pptx");
    const plan = path.join(directory, "plan.json");
    const sources = path.join(directory, "sources.json");
    const originalImage = path.join(directory, "assets", "original.png");
    const replacementImage = path.join(directory, "assets", "replacement.png");
    const originalOutput = path.join(directory, "original.pptx");
    const replacedOutput = path.join(directory, "replaced.pptx");
    const edits = path.join(directory, "image-edits.json");
    await mkdir(path.dirname(originalImage), { recursive: true });
    await writeFile(
      originalImage,
      await sharp({
        create: {
          width: 320,
          height: 180,
          channels: 3,
          background: "#2563eb",
        },
      })
        .png()
        .toBuffer(),
    );
    const replacementBytes = await sharp({
      create: {
        width: 320,
        height: 180,
        channels: 3,
        background: "#ef4444",
      },
    })
      .png()
      .toBuffer();
    await writeFile(replacementImage, replacementBytes);
    await run(
      python,
      [path.resolve("scripts/pptx_native.py"), "create-template", template],
      { cwd: process.cwd(), windowsHide: true },
    );
    await writeFile(
      plan,
      JSON.stringify({
        title: "Picture replacement",
        slides: [
          {
            layout: "content",
            title: "Selected image",
            body: ["Keep this text"],
            image: {
              alias: "source-image-1",
              crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
            },
          },
        ],
      }),
    );
    await writeFile(
      sources,
      JSON.stringify({
        pdfAssets: [
          {
            alias: "source-image-1",
            file: originalImage,
          },
        ],
      }),
    );
    await run(
      python,
      [
        path.resolve("scripts/pptx_native.py"),
        "build",
        template,
        plan,
        sources,
        originalOutput,
      ],
      { cwd: process.cwd(), windowsHide: true },
    );
    const extracted = await extractNativePptxPicture(
      await readFile(originalOutput),
      0,
      0,
    );
    assert.equal(extracted.width, 160);
    assert.equal(extracted.height, 72);
    const croppedOutput = path.join(directory, "cropped.pptx");
    const cropResult = await run(
      python,
      [
        path.resolve("scripts/pptx_native.py"),
        "crop-picture",
        originalOutput,
        "0",
        "0",
        "0.1",
        "0.2",
        "0.5",
        "0.4",
        croppedOutput,
      ],
      { cwd: process.cwd(), windowsHide: true, encoding: "utf8" },
    );
    const crop = JSON.parse(cropResult.stdout);
    assert.deepEqual(crop.crop, [0.15, 0.28, 0.6, 0.56]);
    assert.equal(
      (
        await inspectNativePptxGeometry(await readFile(croppedOutput), [
          "slide-1",
        ])
      ).slides.length,
      1,
    );
    const resizedOutput = path.join(directory, "resized.pptx");
    const resizeResult = await run(
      python,
      [
        path.resolve("scripts/pptx_native.py"),
        "resize-picture",
        croppedOutput,
        "0",
        "0",
        "1.2",
        resizedOutput,
      ],
      { cwd: process.cwd(), windowsHide: true, encoding: "utf8" },
    );
    const beforeGeometry = await inspectNativePptxGeometry(
      await readFile(croppedOutput),
      ["slide-1"],
    );
    const afterGeometry = await inspectNativePptxGeometry(
      await readFile(resizedOutput),
      ["slide-1"],
    );
    assert.notDeepEqual(
      beforeGeometry.slides[0].targets.find(
        (target) => target.kind === "image",
      ),
      afterGeometry.slides[0].targets.find(
        (target) => target.kind === "image",
      ),
    );
    assert.equal(JSON.parse(resizeResult.stdout).scale, 1.2);
    await writeFile(
      edits,
      JSON.stringify([
        { slideIndex: 0, pictureIndex: 0, path: replacementImage },
      ]),
    );
    await run(
      python,
      [
        path.resolve("scripts/pptx_native.py"),
        "replace-pictures",
        originalOutput,
        replacedOutput,
        edits,
      ],
      { cwd: process.cwd(), windowsHide: true },
    );
    const replacementHash = createHash("sha256")
      .update(replacementBytes)
      .digest("hex");
    const archive = await JSZip.loadAsync(await readFile(replacedOutput));
    const media = Object.keys(archive.files).filter((name) =>
      /^ppt\/media\//.test(name),
    );
    const hashes = await Promise.all(
      media.map(async (name) =>
        createHash("sha256")
          .update(await archive.files[name].async("nodebuffer"))
          .digest("hex"),
      ),
    );
    assert.ok(hashes.includes(replacementHash));
    const geometry = await inspectNativePptxGeometry(
      await readFile(replacedOutput),
      ["slide-1"],
    );
    assert.ok(
      geometry.slides[0].targets.some(
        (target) => target.kind === "image" && target.field === "picture.0",
      ),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
