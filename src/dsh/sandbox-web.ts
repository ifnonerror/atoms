import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { query } from "../db.js";
import { get } from "../store.js";
import type { WebArtifactData } from "../schema.js";
import type { SandboxWebArtifact } from "../workflow.js";

function safeName(name: string) {
  return path
    .basename(name)
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .slice(0, 120);
}

export async function prepareWebWorkspace(
  directory: string,
  projectId: string,
  prompt: string,
  attachmentIds: string[],
  baseVersionId?: string | null,
) {
  const inputDir = path.join(directory, "inputs");
  const projectDir = path.join(directory, "project");
  await Promise.all([
    mkdir(inputDir, { recursive: true }),
    mkdir(projectDir, { recursive: true }),
  ]);
  if (baseVersionId) {
    const baseVersion = (
      await query(
        "SELECT sandbox_bundle_key FROM versions WHERE id=$1 AND project_id=$2",
        [baseVersionId, projectId],
      )
    ).rows[0];
    if (baseVersion?.sandbox_bundle_key) {
      const zip = await JSZip.loadAsync(
        await get(baseVersion.sandbox_bundle_key),
      );
      for (const [name, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        const relative = path.posix.normalize(name);
        if (
          relative.startsWith("../") ||
          relative.includes("\\") ||
          relative.startsWith("/")
        )
          throw Error("Saved project bundle contains an unsafe path");
        const target = path.join(projectDir, ...relative.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, await entry.async("nodebuffer"));
      }
    }
  }
  const attachments = (
    await query(
      "SELECT * FROM attachments WHERE project_id=$1 AND id = ANY($2::text[]) AND status='ready'",
      [projectId, attachmentIds],
    )
  ).rows;
  const files: { name: string; path: string; mime: string }[] = [];
  for (const [index, attachment] of attachments.entries()) {
    const name = `${String(index + 1).padStart(2, "0")}-${safeName(attachment.name)}`;
    await writeFile(
      path.join(inputDir, name),
      await get(attachment.object_key),
    );
    files.push({
      name: attachment.name,
      path: `inputs/${name}`,
      mime: attachment.mime,
    });
    if (attachment.normalized?.text) {
      const textName = name + ".txt";
      await writeFile(
        path.join(inputDir, textName),
        attachment.normalized.text,
        "utf8",
      );
      files.push({
        name: attachment.name + " (extracted text)",
        path: `inputs/${textName}`,
        mime: "text/plain",
      });
    }
  }
  await writeFile(
    path.join(directory, "task.md"),
    [
      "# Task",
      prompt,
      "",
      "# Input files",
      ...files.map((file) => `- ${file.path} (${file.name}, ${file.mime})`),
      "",
      "# Required output",
      "Create a complete runnable web application under project/.",
      "The final entry must be project/dist/index.html (preferred) or project/index.html.",
      "Prefer plain HTML/CSS/JavaScript. If a framework materially improves the result, use workspace_install for explicit npm packages and workspace_build for the production build.",
      "Use relative asset paths. Do not use external runtime APIs that require server credentials.",
      "Persist application data only through await window.projectData.get/set/remove; do not use localStorage, sessionStorage, cookies, network requests, or external scripts.",
      "Data read/write failures must be visible, and only mark data saved after the write resolves.",
      "This workspace can produce websites, interactive tools, games, and other browser-side applications. It cannot host an arbitrary Node backend.",
      "Do not launch Chrome, write a separate browser test harness, or execute DOM code in Node. The host runs real browser, interaction, reload and mobile checks after you finish.",
      "Use workspace_run node only as `node --check <file>`. Finish only when the complete primary flow is implemented.",
    ].join("\n"),
    "utf8",
  );
  return { files };
}

async function collectFiles(
  root: string,
  current = root,
  output: string[] = [],
) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (
      [
        "node_modules",
        ".git",
        ".vite",
        ".qa",
        "coverage",
        "tmp",
      ].includes(entry.name)
    )
      continue;
    const target = path.join(current, entry.name);
    const info = await lstat(target);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) await collectFiles(root, target, output);
    else if (info.isFile())
      output.push(path.relative(root, target).split(path.sep).join("/"));
    if (output.length > 1000)
      throw Error("Generated project has too many files");
  }
  return output;
}

export async function finalizeWebWorkspace(
  directory: string,
  projectId: string,
): Promise<{ artifact: WebArtifactData; sandbox: SandboxWebArtifact }> {
  const project = path.join(directory, "project");
  const dist = path.join(project, "dist");
  let entry = "index.html";
  try {
    if ((await lstat(path.join(dist, "index.html"))).isFile())
      entry = "dist/index.html";
  } catch {
    // Fall back to a source-style static project with index.html at its root.
  }
  const entryPath = path.join(project, ...entry.split("/"));
  const entryInfo = await lstat(entryPath).catch(() => null);
  if (!entryInfo?.isFile())
    throw Error("Agent did not create a runnable project entry point");
  const files = await collectFiles(project);
  if (!files.includes(entry))
    throw Error("Generated project manifest is missing its entry point");
  const zip = new JSZip();
  let total = 0;
  for (const file of files) {
    const bytes = await readFile(path.join(project, file));
    total += bytes.length;
    if (total > 32 * 1024 * 1024)
      throw Error("Generated project exceeds the 32MB bundle limit");
    zip.file(file, bytes);
  }
  const bundle = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  });
  const entryHtml = await readFile(entryPath, "utf8");
  const documentTitle = entryHtml
    .match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
    ?.replace(/<[^>]+>/g, "")
    .trim()
    .slice(0, 160);
  const title =
    documentTitle ||
    (await query("SELECT title FROM projects WHERE id=$1", [projectId])).rows[0]
      ?.title ||
    "生成网页应用";
  return {
    artifact: {
      kind: "web_app",
      schemaVersion: 1,
      title,
      html: "<!-- generated sandbox bundle -->",
      css: "",
      js: "",
    },
    sandbox: {
      bundle,
      files,
      entry,
      warnings: [
        `已打包${files.length}个项目文件`,
        "预览通过独立来源的版本化静态包运行",
      ],
    },
  };
}
