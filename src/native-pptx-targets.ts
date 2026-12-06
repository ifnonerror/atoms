import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  NativeTarget,
  type NativePptxGeometryData,
} from "./slide-target.js";

const run = promisify(execFile);
const cache = new Map<string, NativePptxGeometryData>();
const MAX_CACHE_ENTRIES = 64;

function finitePercent(value: unknown, name: string) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100)
    throw Error(`PPTX 文本框坐标无效：${name}`);
  return number;
}

export function normaliseNativePptxGeometry(
  value: any,
  slideIds: string[],
): NativePptxGeometryData {
  const aspectRatio = Number(value?.aspectRatio);
  if (!Number.isFinite(aspectRatio) || aspectRatio < 0.5 || aspectRatio > 4)
    throw Error("PPTX 页面比例无效");
  if (!Array.isArray(value?.slides) || value.slides.length !== slideIds.length)
    throw Error("PPTX 文本框定位页数与当前版本不一致");
  return {
    aspectRatio,
    slides: value.slides.map((slide: any, index: number) => {
      if (!Array.isArray(slide?.targets))
        throw Error(`PPTX 第 ${index + 1} 页缺少文本框定位数据`);
      const seen = new Set<string>();
      const targets = slide.targets.map((target: any) => {
        const parsed = NativeTarget.parse({
          kind: String(target?.field || "").startsWith("picture.")
            ? "image"
            : "text",
          ...target,
          field: target?.field,
          x: finitePercent(target?.x, "x"),
          y: finitePercent(target?.y, "y"),
          w: finitePercent(target?.w, "w"),
          h: finitePercent(target?.h, "h"),
        });
        if (parsed.x + parsed.w > 100.01 || parsed.y + parsed.h > 100.01)
          throw Error(`PPTX 第 ${index + 1} 页文本框超出页面`);
        if (seen.has(parsed.field))
          throw Error(`PPTX 第 ${index + 1} 页文本框定位重复`);
        seen.add(parsed.field);
        return parsed;
      });
      return { slideId: slideIds[index], targets };
    }),
  };
}

/** Extract real PowerPoint shape geometry instead of estimating it from deck JSON. */
export async function inspectNativePptxGeometry(
  pptx: Buffer,
  slideIds: string[],
): Promise<NativePptxGeometryData> {
  const digest = createHash("sha256")
    .update(pptx)
    .update("\0")
    .update(slideIds.join("\0"))
    .digest("hex");
  const cached = cache.get(digest);
  if (cached) return cached;
  const directory = await mkdtemp(path.join(os.tmpdir(), "forma-pptx-targets-"));
  try {
    const input = path.join(directory, "input.pptx");
    await writeFile(input, pptx, { mode: 0o600 });
    const { stdout } = await run(
      process.platform === "win32" ? "python.exe" : "python3",
      [
        path.resolve("scripts/pptx_native.py"),
        "inspect-targets",
        input,
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
        },
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
    );
    const geometry = normaliseNativePptxGeometry(JSON.parse(stdout), slideIds);
    if (cache.size >= MAX_CACHE_ENTRIES)
      cache.delete(cache.keys().next().value!);
    cache.set(digest, geometry);
    return geometry;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function extractNativePptxPicture(
  pptx: Buffer,
  slideIndex: number,
  pictureIndex: number,
): Promise<{ bytes: Buffer; width: number; height: number }> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "forma-pptx-picture-"));
  try {
    const input = path.join(directory, "input.pptx");
    const output = path.join(directory, "picture.png");
    await writeFile(input, pptx, { mode: 0o600 });
    const { stdout } = await run(
      process.platform === "win32" ? "python.exe" : "python3",
      [
        path.resolve("scripts/pptx_native.py"),
        "extract-picture",
        input,
        String(slideIndex),
        String(pictureIndex),
        output,
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
        },
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
    );
    const metadata = JSON.parse(stdout);
    return {
      bytes: await readFile(output),
      width: Number(metadata.width),
      height: Number(metadata.height),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
