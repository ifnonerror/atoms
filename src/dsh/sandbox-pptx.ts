import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { query } from "../db.js";
import { get } from "../store.js";
import { Deck, type DeckData } from "../schema.js";
import { exportPptx } from "../pptx.js";
import type { NativePptxWorkspace } from "./native-pptx.js";

const run = promisify(execFile);
const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

function pythonCommand() {
  return process.platform === "win32" ? "python.exe" : "python3";
}

function safeName(name: string) {
  return path
    .basename(name)
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .slice(0, 120);
}

async function python(args: string[], cwd: string) {
  return run(pythonCommand(), args, {
    cwd,
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8",
    },
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
}

export type PptxWorkspace = NativePptxWorkspace & {
  directory: string;
};

/**
 * Give the official DSH agent a real editable presentation workspace.
 * The host only prepares trusted inputs, validates the submitted file and
 * renders evidence; the agent owns the PPTX mutation and must submit final.pptx.
 */
export async function preparePptxWorkspace(
  directory: string,
  projectId: string,
  prompt: string,
  attachmentIds: string[],
  baseVersionId?: string | null,
): Promise<PptxWorkspace> {
  const inputs = path.join(directory, "inputs");
  const assets = path.join(directory, "assets");
  const scripts = path.join(directory, "scripts");
  const crops = path.join(directory, "crops");
  const output = path.join(directory, "output");
  const temp = path.join(directory, "tmp");
  await Promise.all([
    mkdir(inputs, { recursive: true }),
    mkdir(assets, { recursive: true }),
    mkdir(scripts, { recursive: true }),
    mkdir(crops, { recursive: true }),
    mkdir(output, { recursive: true }),
    mkdir(temp, { recursive: true }),
  ]);
  await copyFile(
    path.resolve("scripts/pptx_native.py"),
    path.join(scripts, "pptx_native.py"),
  );

  const attachments = (
    await query(
      "SELECT * FROM attachments WHERE project_id=$1 AND id = ANY($2::text[]) AND status='ready'",
      [projectId, attachmentIds],
    )
  ).rows;
  const inputFiles: { name: string; path: string; mime: string }[] = [];
  for (const [index, attachment] of attachments.entries()) {
    const name = `${String(index + 1).padStart(2, "0")}-${safeName(attachment.name)}`;
    await writeFile(
      path.join(inputs, name),
      await get(attachment.object_key),
    );
    inputFiles.push({
      name: attachment.name,
      path: `inputs/${name}`,
      mime: attachment.mime,
    });
    if (attachment.normalized?.text) {
      const textName = name + ".txt";
      await writeFile(
        path.join(inputs, textName),
        attachment.normalized.text,
        "utf8",
      );
      inputFiles.push({
        name: attachment.name + " (extracted text)",
        path: `inputs/${textName}`,
        mime: "text/plain",
      });
    }
  }

  let basePptx: Buffer | undefined;
  let baseDeck: DeckData | undefined;
  if (baseVersionId) {
    const baseVersion = (
      await query(
        "SELECT native_pptx_key,object_key FROM versions WHERE id=$1 AND project_id=$2",
        [baseVersionId, projectId],
      )
    ).rows[0];
    if (baseVersion) {
      baseDeck = Deck.parse(
        JSON.parse((await get(baseVersion.object_key)).toString()),
      );
      basePptx = baseVersion.native_pptx_key
        ? await get(baseVersion.native_pptx_key)
        : await exportPptx(baseDeck, projectId);
    }
  }

  const template = attachments.find(
    (attachment: any) => attachment.mime === PPTX_MIME,
  );
  const templateBytes = template
    ? await get(template.object_key)
    : basePptx;
  if (templateBytes) {
    await writeFile(path.join(directory, "template.pptx"), templateBytes);
    await writeFile(
      path.join(directory, "working.pptx"),
      basePptx || templateBytes,
    );
    if (basePptx && template)
      await writeFile(path.join(directory, "input.pptx"), basePptx);
  } else {
    await python(
      [
        path.join(scripts, "pptx_native.py"),
        "create-template",
        path.join(directory, "template.pptx"),
      ],
      directory,
    );
    await copyFile(
      path.join(directory, "template.pptx"),
      path.join(directory, "working.pptx"),
    );
  }
  if (baseDeck)
    await writeFile(
      path.join(directory, "base-deck.json"),
      JSON.stringify(baseDeck),
      "utf8",
    );

  const pdfAssets: {
    alias: string;
    file: string;
    sourceAttachmentId: string;
    source: unknown;
    label: string;
  }[] = [];
  for (const pdf of attachments.filter(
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
      pdfAssets.push({
        alias: `source-pdf-${pdfAssets.length + 1}`,
        file,
        sourceAttachmentId: image.id,
        source: image.normalized?.source,
        label: image.name,
      });
    }
  }

  const imageAssets: {
    alias: string;
    file: string;
    sourceAttachmentId: string;
    mime: string;
    label: string;
  }[] = [];
  for (const image of attachments.filter((attachment: any) =>
    String(attachment.mime).startsWith("image/"),
  )) {
    const extension =
      image.mime === "image/jpeg"
        ? ".jpg"
        : image.mime === "image/webp"
          ? ".webp"
          : ".png";
    const file = path.posix.join(
      "assets",
      `image-${image.id.slice(0, 8)}-${imageAssets.length + 1}${extension}`,
    );
    await writeFile(path.join(directory, file), await get(image.object_key));
    imageAssets.push({
      alias: `source-image-${imageAssets.length + 1}`,
      file,
      sourceAttachmentId: image.id,
      mime: image.mime,
      label: image.name,
    });
  }

  const sourceManifest = JSON.stringify(
    {
      template: "template.pptx",
      working: "working.pptx",
      requiredOutput: "final.pptx",
      pdfAssets,
      imageAssets,
      inputs: inputFiles,
    },
    null,
    2,
  );
  await writeFile(path.join(directory, "sources.json"), sourceManifest);
  await writeFile(
    path.join(directory, "task.md"),
    [
      "# Task",
      prompt,
      "",
      "# Workspace",
      "- template.pptx: trusted starting template (masters, theme and layouts must be preserved when it contains slides)",
      "- working.pptx: current editable file; copy it to final.pptx and modify the copy",
      "- sources.json: exact input and image asset paths",
      "- assets/: source images that may be embedded; never invent a replacement for an explicitly requested source figure",
      "- `workspace_read` is UTF-8 text only. Never pass a .pptx, .pdf, image, archive or other binary file to it.",
      "- Do not render, extract or dump template.pptx yourself. The host-provided template summary and sources.json are sufficient.",
      "- Treat template slides as visual/style references. Do not copy their paper topic, factual content or title unless the user explicitly asks.",
      "",
      "# Required output",
      "Create final.pptx in the workspace root. It must be a real editable PowerPoint file with 1-30 slides.",
      "Preferred completion: call workspace_submit_plan once with the complete plan JSON; the tool writes plan.json, runs the trusted builder and validates final.pptx.",
      "For template-based generation write plan.json and run: python scripts/pptx_native.py build template.pptx plan.json sources.json final.pptx",
      "For original paper figures, use an image object containing the source-pdf-N alias and a normalized crop around the actual figure. Do not embed a whole PDF page as the figure. Do not write a custom image-cropping script and do not create generated image directories.",
      "Do not create dump_layouts, export_template, inspect or other one-off template probing scripts.",
      "Name custom Python files with a .py extension and pass the exact relative path to workspace_run.",
      "If Python exits non-zero, read the stderr in the tool result, inspect the script with workspace_read, fix it, and do not repeat the identical command.",
      "Do not merely write a plan or JSON and do not claim completion without saving final.pptx.",
      "When the user supplied a PPTX template or asks to preserve an existing version, keep its masters, theme, layouts and unrelated slides.",
      "If the user requires original paper figures, embed the exact files listed in sources.json; do not redraw them with shapes, SVG or CSS.",
      "Keep text inside its shape, avoid shapes beyond slide bounds, avoid dense tiny text, and leave readable margins.",
      "Run `python scripts/pptx_native.py validate final.pptx` after saving. If it reports an error, fix the file before finishing.",
      "Do not access the network or any path outside this workspace.",
    ].join("\n"),
    "utf8",
  );

  let templateSummary = "{}";
  const inspectTarget = path.join(directory, "working.pptx");
  try {
    const inspected = await python(
      [
        path.join(scripts, "pptx_native.py"),
        "inspect",
        inspectTarget,
      ],
      directory,
    );
    templateSummary = inspected.stdout;
  } catch {
    // An empty default template is valid; inspect reports no slides.
  }

  return {
    directory,
    templateName:
      template?.name?.replace(/\.pptx$/i, "") ||
      baseDeck?.title ||
      "新建演示文稿",
    pdfAssetCount: pdfAssets.length,
    sourceManifest,
    templateSummary,
    mode: basePptx ? "edit" : "create",
    ...(baseDeck ? { baseDeck } : {}),
  };
}
