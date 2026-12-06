import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Deck, type DeckData } from "../schema.js";
import { query } from "../db.js";
import { get } from "../store.js";
import { checkPptxPackage } from "../pptx-package.js";
import type { NativePptxArtifact } from "../workflow.js";

const run = promisify(execFile);
const pythonEnv = {
  ...process.env,
  PYTHONUTF8: "1",
  PYTHONIOENCODING: "utf-8",
};

export type NativePptxWorkspace = {
  directory: string;
  templateName: string;
  pdfAssetCount: number;
  sourceManifest: string;
  templateSummary: string;
  mode: "create" | "edit";
  baseDeck?: DeckData;
  allowExistingQualityErrors?: boolean;
};
export type NativeImageReplacement = {
  slideIndex: number;
  pictureIndex: number;
  name: string;
  bytes: Buffer;
};

export async function prepareNativePptxWorkspace(
  directory: string,
  projectId: string,
  attachmentIds: string[],
  baseVersionId?: string | null,
): Promise<NativePptxWorkspace | null> {
  const parents = (
    await query(
      "SELECT * FROM attachments WHERE project_id=$1 AND id = ANY($2::text[]) AND status='ready'",
      [projectId, attachmentIds],
    )
  ).rows;
  const template = parents.find(
    (attachment: any) =>
      attachment.mime ===
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  let baseDeck: DeckData | undefined;
  let basePptx: Buffer | undefined;
  if (baseVersionId) {
    const baseVersion = (
      await query(
        "SELECT native_pptx_key,object_key FROM versions WHERE id=$1 AND project_id=$2",
        [baseVersionId, projectId],
      )
    ).rows[0];
    if (baseVersion?.native_pptx_key) {
      baseDeck = Deck.parse(
        JSON.parse((await get(baseVersion.object_key)).toString()),
      );
      basePptx = await get(baseVersion.native_pptx_key);
    }
  }
  if (!template && !basePptx) return null;
  const editMode = !template && Boolean(basePptx);
  const templateBytes = template ? await get(template.object_key) : basePptx!;
  await Promise.all([
    writeFile(path.join(directory, "template.pptx"), templateBytes),
    writeFile(path.join(directory, "working.pptx"), templateBytes),
    ...(editMode
      ? [writeFile(path.join(directory, "input.pptx"), basePptx!)]
      : []),
    ...(editMode && baseDeck
      ? [
          writeFile(
            path.join(directory, "base-deck.json"),
            JSON.stringify(baseDeck),
          ),
        ]
      : []),
    mkdir(path.join(directory, "assets"), { recursive: true }),
    mkdir(path.join(directory, "scripts"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(
      path.join(directory, "scripts", "pptx_native.py"),
      await readFile(path.resolve("scripts/pptx_native.py")),
    ),
  ]);

  const assets: {
    alias: string;
    file: string;
    sourceAttachmentId: string;
    source: unknown;
    label: string;
  }[] = [];
  for (const pdf of parents.filter(
    (attachment: any) => attachment.mime === "application/pdf",
  )) {
    const derived = (
      await query(
        "SELECT id,name,object_key,normalized FROM attachments WHERE derived_from=$1 AND project_id=$2 AND status='ready' ORDER BY coalesce((normalized->>'imageIndex')::int,0)",
        [pdf.id, projectId],
      )
    ).rows;
    for (const [index, image] of derived.entries()) {
      const page = Number(image.normalized?.source?.page || index + 1);
      const file = path.posix.join(
        "assets",
        `pdf-${pdf.id.slice(0, 8)}-page-${String(page).padStart(2, "0")}-${index + 1}.png`,
      );
      await writeFile(path.join(directory, file), await get(image.object_key));
      assets.push({
        alias: `source-pdf-${assets.length + 1}`,
        file,
        sourceAttachmentId: image.id,
        source: image.normalized?.source,
        label: image.name,
      });
    }
  }
  const sourceManifest = JSON.stringify(
    {
      template: "template.pptx",
      working: "working.pptx",
      output: "final.pptx",
      plan: "plan.json",
      pdfAssets: assets,
    },
    null,
    2,
  );
  await writeFile(path.join(directory, "sources.json"), sourceManifest);
  return {
    directory,
    templateName: template?.name || baseDeck?.title || "演示文稿.pptx",
    pdfAssetCount: assets.length,
    sourceManifest,
    templateSummary: JSON.stringify({
      theme: template?.normalized?.template?.theme || baseDeck?.theme || null,
      layouts: (
        template?.normalized?.template?.layouts ||
        baseDeck?.slides?.map((slide, index) => ({
          name: `现有页面 ${index + 1} · ${slide.layout}`,
          placeholders: [],
        })) ||
        []
      ).map((layout: any) => ({
        name: layout.name,
        placeholders: layout.placeholders,
      })),
    }),
    mode: editMode ? "edit" : "create",
    ...(editMode && baseDeck ? { baseDeck } : {}),
  };
}

function normaliseNativeDeck(value: any): DeckData {
  const slides = (value.slides || [])
    .slice(0, 30)
    .map((slide: any, index: number) => {
      const layout = [
        "cover",
        "section",
        "bullets",
        "two-column",
        "image",
        "summary",
        "table",
      ].includes(slide.layout)
        ? slide.layout
        : "bullets";
      const body = (slide.body || [])
        .slice(0, 8)
        .map((line: unknown) => String(line).slice(0, 600));
      const secondary = (slide.secondary || [])
        .slice(0, 8)
        .map((line: unknown) => String(line).slice(0, 600));
      const table =
        layout === "table" &&
        Array.isArray(slide.table?.columns) &&
        Array.isArray(slide.table?.rows)
          ? {
              columns: slide.table.columns
                .slice(0, 4)
                .map((cell: unknown) => String(cell).slice(0, 80)),
              rows: slide.table.rows
                .slice(0, 5)
                .map((row: unknown[]) =>
                  row.slice(0, 4).map((cell) => String(cell).slice(0, 160)),
                ),
            }
          : undefined;
      return {
        id: String(slide.id || `native-${index + 1}`).slice(0, 80),
        layout,
        title: String(slide.title || "未命名页面").slice(0, 160),
        body: layout === "table" ? [] : body,
        secondary: layout === "two-column" ? secondary : [],
        ...(slide.notes ? { notes: String(slide.notes).slice(0, 4000) } : {}),
        ...(table ? { table } : {}),
      };
    });
  return Deck.parse({
    kind: "slides",
    schemaVersion: 1,
    title: String(value.title || "原生演示文稿").slice(0, 160),
    theme: {
      name: "原生 PPTX",
      background: "#FFFFFF",
      foreground: "#111111",
      accent: "#4472C4",
    },
    slides,
  });
}

async function renderPptx(
  directory: string,
  pptxPath: string,
  folder = "previews",
) {
  const output = path.join(directory, folder);
  await mkdir(output, { recursive: true });
  if (process.platform === "win32") {
    await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.resolve("scripts/render-pptx.ps1"),
        "-InputPath",
        pptxPath,
        "-OutputDirectory",
        output,
      ],
      { timeout: 180_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
  } else {
    await run(
      "soffice",
      ["--headless", "--convert-to", "pdf", "--outdir", output, pptxPath],
      { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const pdf = (await readdir(output)).find((name) => name.endsWith(".pdf"));
    if (!pdf) throw Error("LibreOffice did not produce a PDF preview");
    await run(
      "pdftoppm",
      ["-png", "-r", "120", path.join(output, pdf), path.join(output, "slide")],
      { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 },
    );
  }
  return (await readdir(output))
    .filter((name) => /^slide-\d+\.png$/.test(name))
    .sort(
      (a, b) =>
        Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0),
    )
    .map((name) => path.join(output, name));
}

export async function finalizeNativePptx(
  workspace: NativePptxWorkspace,
): Promise<{ artifact: DeckData; native: NativePptxArtifact }> {
  const output = path.join(workspace.directory, "final.pptx");
  let nativeEditedDeck: DeckData | undefined;
  try {
    await readFile(output);
  } catch {
    const plan =
      workspace.mode === "edit"
        ? path.join(workspace.directory, "edits.json")
        : path.join(workspace.directory, "plan.json");
    if (workspace.mode === "edit") {
      const edits = JSON.parse(await readFile(plan, "utf8"));
      if (!workspace.baseDeck || !Array.isArray(edits) || !edits.length)
        throw Error("原生PPTX编辑计划为空");
      const pythonEdits = edits.map((edit: any) => {
        const slideIndex = workspace.baseDeck!.slides.findIndex(
          (slide) => slide.id === edit.slideId,
        );
        if (slideIndex < 0)
          throw Error(`编辑引用了不存在的幻灯片：${edit.slideId}`);
        if (
          !/^(title|body|secondary|notes|table\.columns\.\d+|table\.rows\.\d+\.\d+)$/.test(
            edit.field,
          )
        )
          throw Error(`不支持的原生字段编辑：${edit.field}`);
        return {
          slideIndex,
          field: edit.field,
          value: edit.value,
        };
      });
      nativeEditedDeck = structuredClone(workspace.baseDeck);
      for (const edit of edits) {
        const slide = nativeEditedDeck.slides.find(
          (item) => item.id === edit.slideId,
        );
        if (!slide) throw Error(`编辑引用了不存在的幻灯片：${edit.slideId}`);
        (slide as any)[edit.field] = structuredClone(edit.value);
      }
      Deck.parse(nativeEditedDeck);
      const pythonEditsPath = path.join(
        workspace.directory,
        "python-edits.json",
      );
      await writeFile(pythonEditsPath, JSON.stringify(pythonEdits));
      await run(
        process.platform === "win32" ? "python.exe" : "python3",
        [
          path.join(workspace.directory, "scripts", "pptx_native.py"),
          "apply-edits",
          path.join(workspace.directory, "input.pptx"),
          output,
          pythonEditsPath,
        ],
        {
          cwd: workspace.directory,
          env: pythonEnv,
          encoding: "utf8",
          timeout: 120_000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
    } else {
      await run(
        process.platform === "win32" ? "python.exe" : "python3",
        [
          path.join(workspace.directory, "scripts", "pptx_native.py"),
          "build",
          path.join(workspace.directory, "template.pptx"),
          plan,
          path.join(workspace.directory, "sources.json"),
          output,
        ],
        {
          cwd: workspace.directory,
          env: pythonEnv,
          encoding: "utf8",
          timeout: 120_000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
    }
  }
  const bytes = await readFile(output);
  const inspected = JSON.parse(
    (
      await run(
        process.platform === "win32" ? "python.exe" : "python3",
        [
          path.join(workspace.directory, "scripts", "pptx_native.py"),
          "validate",
          output,
        ],
        {
          cwd: workspace.directory,
          env: pythonEnv,
          encoding: "utf8",
          timeout: 120_000,
          maxBuffer: 2 * 1024 * 1024,
        },
      )
    ).stdout,
  );
  const slideCount = Number(inspected.slides);
  if (
    Array.isArray(inspected.errors) &&
    inspected.errors.length &&
    !workspace.allowExistingQualityErrors
  )
    throw Error(
      `PPTX几何与文字容量检查失败：${inspected.errors.slice(0, 8).join("；")}`,
    );
  await checkPptxPackage(bytes, slideCount);
  const deck =
    nativeEditedDeck ||
    normaliseNativeDeck(
      JSON.parse(
        (
          await run(
            process.platform === "win32" ? "python.exe" : "python3",
            [
              path.join(workspace.directory, "scripts", "pptx_native.py"),
              "inspect",
              output,
            ],
            {
              cwd: workspace.directory,
              env: pythonEnv,
              encoding: "utf8",
              timeout: 120_000,
              maxBuffer: 8 * 1024 * 1024,
            },
          )
        ).stdout,
      ),
    );
  if (workspace.mode === "edit" && workspace.baseDeck) {
    if (deck.slides.length !== workspace.baseDeck.slides.length)
      throw Error("原生PPTX直接编辑不得增加或删除页面");
    deck.slides.forEach((slide, index) => {
      slide.id = workspace.baseDeck!.slides[index].id;
    });
  }
  deck.title =
    deck.title === "final"
      ? workspace.templateName.replace(/\.pptx$/i, "")
      : deck.title;
  const previewFiles = await renderPptx(workspace.directory, output);
  if (previewFiles.length !== slideCount)
    throw Error(
      `PPTX预览页数不一致：${previewFiles.length}张图，${slideCount}页`,
    );
  const previews = await Promise.all(
    previewFiles.map((file) => readFile(file)),
  );
  const backgroundPptx = path.join(workspace.directory, "textless.pptx");
  await run(
    process.platform === "win32" ? "python.exe" : "python3",
    [
      path.join(workspace.directory, "scripts", "pptx_native.py"),
      "create-textless",
      output,
      backgroundPptx,
    ],
    {
      cwd: workspace.directory,
      env: pythonEnv,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  const backgroundFiles = await renderPptx(
    workspace.directory,
    backgroundPptx,
    "previews-background",
  );
  if (backgroundFiles.length !== slideCount)
    throw Error(
      `PPTX文字背景预览页数不一致：${backgroundFiles.length}张图，${slideCount}页`,
    );
  const backgrounds = await Promise.all(
    backgroundFiles.map((file) => readFile(file)),
  );
  return {
    artifact: deck,
    native: {
      pptx: bytes,
      previews,
      backgrounds,
      slideCount,
      warnings: [
        "已保存来自隔离工作区的原生PPTX；母版、版式和可编辑对象由PowerPoint文件本身保留",
        `已生成${previews.length}张视觉预览`,
        `已生成${backgrounds.length}张无文字背景预览，用于网页原位文字编辑`,
        ...(workspace.allowExistingQualityErrors &&
        Array.isArray(inspected.errors) &&
        inspected.errors.length
          ? [
              `图片替换保留了原PPT已有的${inspected.errors.length}项文字/几何提示`,
            ]
          : []),
        ...(Array.isArray(inspected.warnings) ? inspected.warnings : []),
      ],
    },
  };
}

/** Lazily derive text-free previews for versions created before background caching. */
export async function createNativeBackgroundPreviews(
  pptx: Buffer,
  dataDirectory: string,
) {
  const directory = await mkdtemp(
    path.join(path.resolve(dataDirectory), "native-background-"),
  );
  try {
    const input = path.join(directory, "input.pptx");
    const textless = path.join(directory, "textless.pptx");
    await Promise.all([
      writeFile(input, pptx),
      mkdir(path.join(directory, "scripts"), { recursive: true }),
    ]);
    await writeFile(
      path.join(directory, "scripts", "pptx_native.py"),
      await readFile(path.resolve("scripts/pptx_native.py")),
    );
    await run(
      process.platform === "win32" ? "python.exe" : "python3",
      [
        path.join(directory, "scripts", "pptx_native.py"),
        "create-textless",
        input,
        textless,
      ],
      {
        cwd: directory,
        env: pythonEnv,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 2 * 1024 * 1024,
      },
    );
    const files = await renderPptx(directory, textless, "previews-background");
    return Promise.all(files.map((file) => readFile(file)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function editNativePptx(
  source: Buffer,
  baseDeck: DeckData,
  nextDeck: DeckData,
  dataDirectory: string,
  imageReplacements: NativeImageReplacement[] = [],
) {
  if (baseDeck.slides.length !== nextDeck.slides.length)
    throw Error("原生PPTX直接编辑暂不支持增删页面");
  const edits: {
    slideIndex: number;
    field: string;
    value: string | string[];
  }[] = [];
  for (const [slideIndex, before] of baseDeck.slides.entries()) {
    const after = nextDeck.slides[slideIndex];
    if (before.id !== after.id || before.layout !== after.layout)
      throw Error("原生PPTX直接编辑暂不支持改变页面顺序或布局");
    if (before.title !== after.title)
      edits.push({ slideIndex, field: "title", value: after.title });
    if (JSON.stringify(before.body) !== JSON.stringify(after.body))
      edits.push({ slideIndex, field: "body", value: after.body });
    if (JSON.stringify(before.secondary) !== JSON.stringify(after.secondary))
      edits.push({
        slideIndex,
        field: "secondary",
        value: after.secondary,
      });
    if ((before.notes || "") !== (after.notes || ""))
      edits.push({ slideIndex, field: "notes", value: after.notes || "" });
    if (JSON.stringify(before.table) !== JSON.stringify(after.table) && after.table) {
      after.table.columns.forEach((value, column) =>
        edits.push({
          slideIndex,
          field: `table.columns.${column}`,
          value,
        }),
      );
      after.table.rows.forEach((row, rowIndex) =>
        row.forEach((value, column) =>
          edits.push({
            slideIndex,
            field: `table.rows.${rowIndex}.${column}`,
            value,
          }),
        ),
      );
    }
  }
  if (!edits.length && !imageReplacements.length)
    throw Error("内容没有变化，无需保存");
  const directory = await mkdtemp(
    path.join(path.resolve(dataDirectory), "native-direct-"),
  );
  try {
    await mkdir(path.join(directory, "scripts"), { recursive: true });
    await writeFile(path.join(directory, "input.pptx"), source);
    await writeFile(
      path.join(directory, "scripts", "pptx_native.py"),
      await readFile(path.resolve("scripts/pptx_native.py")),
    );
    const editsPath = path.join(directory, "edits.json");
    await writeFile(editsPath, JSON.stringify(edits));
    const output = path.join(directory, "final.pptx");
    const python = process.platform === "win32" ? "python.exe" : "python3";
    const script = path.join(directory, "scripts", "pptx_native.py");
    const command = (args: string[]) =>
      run(python, [script, ...args], {
        cwd: directory,
        env: pythonEnv,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 2 * 1024 * 1024,
      });
    let current = path.join(directory, "input.pptx");
    if (edits.length) {
      const textOutput = path.join(directory, "text-edited.pptx");
      await command(["apply-edits", current, textOutput, editsPath]);
      current = textOutput;
    }
    if (imageReplacements.length) {
      const imageDirectory = path.join(directory, "replacement-images");
      await mkdir(imageDirectory, { recursive: true });
      const imageEdits = [];
      for (const [index, replacement] of imageReplacements.entries()) {
        const extension = path.extname(replacement.name).toLowerCase();
        const filename = `image-${index}${/^\.[a-z0-9]{1,5}$/.test(extension) ? extension : ".png"}`;
        const imagePath = path.join(imageDirectory, filename);
        await writeFile(imagePath, replacement.bytes);
        imageEdits.push({
          slideIndex: replacement.slideIndex,
          pictureIndex: replacement.pictureIndex,
          path: imagePath,
        });
      }
      const imageEditsPath = path.join(directory, "image-edits.json");
      await writeFile(imageEditsPath, JSON.stringify(imageEdits));
      await command([
        "replace-pictures",
        current,
        output,
        imageEditsPath,
      ]);
    } else {
      await copyFile(current, output);
    }
    return await finalizeNativePptx({
      directory,
      templateName: baseDeck.title,
      pdfAssetCount: 0,
      sourceManifest: "{}",
      templateSummary: "{}",
      mode: "edit",
      baseDeck,
      allowExistingQualityErrors: !edits.length,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
