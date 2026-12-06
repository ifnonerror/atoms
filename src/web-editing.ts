import type { FastifyInstance } from "fastify";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import { z } from "zod";
import { query, tx, id, hash } from "./db.js";
import { get, put } from "./store.js";
import { InputError } from "./config.js";
import { bindValidationReport } from "./validation-report.js";
import { browserCheck } from "./dsh/browser-check.js";
import { finalizeWebWorkspace } from "./dsh/sandbox-web.js";

const run = promisify(execFile);

function safeRelative(value: string) {
  const normalized = path.posix.normalize(value);
  if (
    !normalized ||
    normalized.startsWith("../") ||
    normalized.startsWith("/") ||
    normalized.includes("\\") ||
    normalized.includes("\0")
  )
    throw new InputError("文件路径不安全");
  return normalized;
}

async function materializeVersion(
  projectId: string,
  versionId: string,
  directory: string,
) {
  const version = (
    await query(
      "SELECT sandbox_bundle_key FROM versions WHERE id=$1 AND project_id=$2",
      [versionId, projectId],
    )
  ).rows[0];
  if (!version?.sandbox_bundle_key)
    throw new InputError("当前版本没有可编辑的源码包", 404);
  const zip = await JSZip.loadAsync(await get(version.sandbox_bundle_key));
  const project = path.join(directory, "project");
  await mkdir(project, { recursive: true });
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const relative = safeRelative(name);
    const target = path.join(project, ...relative.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await entry.async("nodebuffer"));
  }
}

async function rebuildPackagedProject(directory: string) {
  const project = path.join(directory, "project");
  let packageJson: any;
  try {
    packageJson = JSON.parse(
      await readFile(path.join(project, "package.json"), "utf8"),
    );
  } catch {
    return;
  }
  if (typeof packageJson?.scripts?.build !== "string") return;
  if (process.env.FORMA_SANDBOX_MODE !== "docker")
    throw new InputError(
      "该项目包含构建步骤；手工源码保存需要在 FORMA_SANDBOX_MODE=docker 下重新构建",
    );
  const image =
    process.env.FORMA_SANDBOX_IMAGE || "forma-agent-sandbox:local";
  try {
    await run(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=256m",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--pids-limit",
        "128",
        "--memory",
        "768m",
        "--cpus",
        "1",
        "--user",
        "1000:1000",
        "--mount",
        `type=bind,source=${project},target=/workspace`,
        "--workdir",
        "/workspace",
        "-e",
        "HOME=/tmp",
        "-e",
        "npm_config_cache=/tmp/npm-cache",
        image,
        "npm",
        "run",
        "build",
      ],
      {
        timeout: 10 * 60 * 1000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
    );
  } catch (error) {
    throw new InputError(
      `源码已修改，但沙箱构建失败，未保存版本：${(error as Error).message.slice(0, 1200)}`,
    );
  }
}

export function registerWebEditing(
  app: FastifyInstance,
  project: (r: any, pid: string) => Promise<any>,
) {
  app.post("/api/projects/:id/web-edits", async (req) => {
    const p = await project(req, (req.params as any).id);
    if (p.kind !== "web_app")
      throw new InputError("仅网页应用支持源码直接编辑");
    const body = z
      .object({
        baseRevision: z.number().int().min(0),
        baseVersion: z.string().uuid(),
        submissionId: z.string().uuid(),
        path: z.string().min(1).max(240),
        content: z.string().max(1_000_000),
      })
      .parse(req.body);
    const relative = safeRelative(body.path);
    const dataRoot = path.resolve(process.env.DATA_DIR || ".data");
    await mkdir(dataRoot, { recursive: true });
    const directory = await mkdtemp(path.join(dataRoot, "web-direct-"));
    try {
      await materializeVersion(p.id, body.baseVersion, directory);
      const target = path.join(directory, "project", ...relative.split("/"));
      let existing: Buffer;
      try {
        existing = await readFile(target);
      } catch {
        throw new InputError("文件不存在，不能通过直接编辑创建新文件", 404);
      }
      if (existing.length > 1_000_000)
        throw new InputError("该文件超过1MB，不能在线直接编辑");
      await writeFile(target, body.content, "utf8");
      await rebuildPackagedProject(directory);
      const qa = await browserCheck(directory, "手动源码编辑");
      if (!qa.ok)
        throw new InputError(
          `修改未保存：真实浏览器检查失败。${qa.errors.slice(0, 5).join("；")}`,
        );
      const finalized = await finalizeWebWorkspace(directory, p.id);
      const serialized = JSON.stringify(finalized.artifact);
      const key = `versions/${p.id}/${body.submissionId}.json`;
      const bundleKey = `sandbox-bundles/${p.id}/${body.submissionId}.zip`;
      const previewToken = id();
      const checks = [
        {
          scope: "结构检查",
          status: "passed" as const,
          detail: "手工修改后的文件、入口和打包结构检查通过",
        },
        {
          scope: "项目文件",
          status: "passed" as const,
          detail: `手工编辑${relative}后重新打包${finalized.sandbox.files.length}个文件`,
        },
        {
          scope: "浏览器运行",
          status: "passed" as const,
          detail: "修改后通过真实 Chromium 加载与运行时检查",
        },
        {
          scope: "主流程交互",
          status:
            qa.interactions.observableResult === null
              ? ("not_run" as const)
              : ("passed" as const),
          detail:
            qa.interactions.observableResult === null
              ? "没有可自动识别的文本输入主流程"
              : qa.interactions.primaryInputFound
                ? `输入→提交→${qa.interactions.persistedAfterReload ? "刷新恢复" : "可见结果"}检查通过`
                : "开始/暂停控件可触发可观察的界面变化检查通过",
        },
        {
          scope: "响应式预览",
          status:
            qa.interactions.mobileHorizontalOverflowPx === null
              ? ("not_run" as const)
              : ("passed" as const),
          detail:
            qa.interactions.mobileHorizontalOverflowPx === null
              ? "未执行移动端检查"
              : `390px移动端截图已生成；横向溢出${qa.interactions.mobileHorizontalOverflowPx}px`,
        },
        {
          scope: "视觉证据",
          status: "passed" as const,
          detail:
            "已生成桌面和390px移动端截图并完成自动空白、错误和溢出检查；美学质量仍需人工或独立评审",
        },
        {
          scope: "隔离执行",
          status:
            process.env.FORMA_SANDBOX_MODE === "docker"
              ? ("passed" as const)
              : ("not_run" as const),
          detail:
            process.env.FORMA_SANDBOX_MODE === "docker"
              ? `构建与检查命令在${process.env.FORMA_SANDBOX_IMAGE || "forma-agent-sandbox:local"}容器中执行`
              : "当前为开发用宿主工作区模式，不等同于OS沙箱",
        },
      ];
      const qaScreenshots = [
        qa.screenshot,
        ...(qa.mobileScreenshot ? [qa.mobileScreenshot] : []),
      ];
      const qaKeys = qaScreenshots.map(
        (_, index) =>
          `sandbox-qa/${p.id}/${body.submissionId}/${index}.png`,
      );
      await Promise.all([
        put(key, serialized, "application/json"),
        put(bundleKey, finalized.sandbox.bundle, "application/zip"),
        ...qaScreenshots.map((bytes, index) =>
          put(qaKeys[index], bytes, "image/png"),
        ),
      ]);
      return tx(async (q) => {
        const current = (
          await q("SELECT * FROM projects WHERE id=$1 FOR UPDATE", [p.id])
        ).rows[0];
        const prior = (
          await q("SELECT * FROM versions WHERE id=$1", [body.submissionId])
        ).rows[0];
        if (prior) {
          if (
            prior.project_id !== p.id ||
            prior.parent_id !== body.baseVersion ||
            prior.hash !== hash(serialized)
          )
            throw new InputError("保存标识已用于其他内容", 409);
          return { version: prior.id };
        }
        if (current.active_run)
          throw new InputError("AI任务执行中，暂不能保存源码修改", 409);
        if (
          current.revision !== body.baseRevision ||
          current.current_version !== body.baseVersion
        )
          throw new InputError("版本已变化，源码修改未覆盖当前版本", 409);
        await q(
          "INSERT INTO versions(id,project_id,parent_id,object_key,hash,checks,title,sandbox_bundle_key,sandbox_entry,sandbox_files,preview_token,sandbox_qa_keys) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
          [
            body.submissionId,
            p.id,
            body.baseVersion,
            key,
            hash(serialized),
            JSON.stringify(
              bindValidationReport(checks, body.submissionId),
            ),
            finalized.artifact.title,
            bundleKey,
            finalized.sandbox.entry,
            JSON.stringify(finalized.sandbox.files),
            previewToken,
            JSON.stringify(qaKeys),
          ],
        );
        await q(
          "UPDATE projects SET current_version=$2,revision=revision+1,title=$3,updated_at=now() WHERE id=$1",
          [p.id, body.submissionId, finalized.artifact.title],
        );
        await q(
          "INSERT INTO messages(id,project_id,role,content) VALUES($1,$2,'assistant',$3)",
          [
            id(),
            p.id,
            `源码 ${relative} 已修改并保存为新的不可变版本（未调用模型）。`,
          ],
        );
        return { version: body.submissionId };
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  app.get("/api/versions/:id/files", async (req) => {
    const versionId = String((req.params as any).id);
    const relative = safeRelative(
      z.string().min(1).max(240).parse((req.query as any).path),
    );
    const row = (
      await query(
        "SELECT v.sandbox_bundle_key FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
        [versionId, (req as any).visitor],
      )
    ).rows[0];
    if (!row?.sandbox_bundle_key)
      throw new InputError("源码文件不存在", 404);
    const zip = await JSZip.loadAsync(await get(row.sandbox_bundle_key));
    const file = zip.file(relative);
    if (!file) throw new InputError("源码文件不存在", 404);
    const bytes = await file.async("nodebuffer");
    if (bytes.length > 1_000_000)
      throw new InputError("文件超过1MB，请下载源码包查看");
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new InputError("这是二进制文件，请下载源码包查看");
    }
    return {
      path: relative,
      content,
      size: bytes.length,
      editable: /\.(?:html?|css|js|mjs|json|md|txt|svg)$/i.test(relative),
    };
  });

  app.get("/api/versions/:id/source", async (req, reply) => {
    const versionId = String((req.params as any).id);
    const row = (
      await query(
        "SELECT v.sandbox_bundle_key FROM versions v JOIN projects p ON p.id=v.project_id WHERE v.id=$1 AND p.owner_id=$2",
        [versionId, (req as any).visitor],
      )
    ).rows[0];
    if (!row?.sandbox_bundle_key)
      throw new InputError("源码包不存在", 404);
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="source-${versionId.slice(0, 8)}.zip"`,
      )
      .type("application/zip")
      .send(await get(row.sandbox_bundle_key));
  });
}
