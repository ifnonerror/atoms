import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { Context } from "@deepseek-ai/cordis";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import type {} from "@deepseek-ai/dsh-agent";

const execute = promisify(execFile);
export const name = "forma-workspace-tools";
export const inject = ["tools"];

const continuationCounts = new WeakMap<object, number>();

function safePath(root: string, relative: string) {
  if (!relative || path.isAbsolute(relative))
    throw Error("Workspace path must be relative");
  const resolved = path.resolve(root, relative);
  if (resolved !== root && !resolved.startsWith(root + path.sep))
    throw Error("Workspace path escapes the task root");
  return resolved;
}

function planImageAlias(value: unknown) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const image = value as { alias?: unknown; source?: unknown };
  return String(image.alias || image.source || "");
}

function validPlanImageCrop(value: unknown) {
  if (value === undefined) return true;
  if (typeof value === "string" && /^source-(?:pdf|image)-\d+$/.test(value))
    return true;
  if (!value || typeof value !== "object") return false;
  const image = value as {
    alias?: unknown;
    source?: unknown;
    crop?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  };
  if (!/^source-(?:pdf|image)-\d+$/.test(planImageAlias(image))) return false;
  if (!image.crop) return true;
  const values = [
    Number(image.crop.x),
    Number(image.crop.y),
    Number(image.crop.width),
    Number(image.crop.height),
  ];
  return (
    values.every(Number.isFinite) &&
    values.every((item) => item >= 0 && item <= 1) &&
    values[2] >= 0.02 &&
    values[3] >= 0.02 &&
    values[0] + values[2] <= 1.000001 &&
    values[1] + values[3] <= 1.000001
  );
}

function hasCroppedPdfFigure(plan: any, pdfAliases: string[]) {
  return (Array.isArray(plan?.slides) ? plan.slides : []).some((slide: any) => {
    const image = slide?.image;
    return (
      image &&
      typeof image === "object" &&
      image.crop &&
      pdfAliases.includes(planImageAlias(image))
    );
  });
}

function validateCommandArguments(root: string, args: string[]) {
  for (const arg of args) {
    if (!arg || arg.startsWith("-") || /^[a-zA-Z]+:\/\//.test(arg)) continue;
    if (path.isAbsolute(arg)) {
      const resolved = path.resolve(arg);
      if (resolved !== root && !resolved.startsWith(root + path.sep))
        throw Error("Command path escapes the task workspace");
      continue;
    }
    if (arg.includes(".."))
      throw Error("Command path may not contain parent traversal");
  }
}

const binaryExtensions = new Set([
  ".7z",
  ".bin",
  ".bmp",
  ".doc",
  ".docx",
  ".gif",
  ".gz",
  ".jpeg",
  ".jpg",
  ".mp3",
  ".mp4",
  ".pdf",
  ".png",
  ".pptx",
  ".rar",
  ".webp",
  ".xls",
  ".xlsx",
  ".zip",
]);

/** workspace_read is deliberately text-only; binary mistakes must remain recoverable tool errors. */
export function decodeWorkspaceText(
  bytes: Uint8Array,
  relative: string,
  maxBytes = 4_000_000,
) {
  const extension = path.extname(relative).toLowerCase();
  if (binaryExtensions.has(extension)) {
    const hint =
      extension === ".pptx"
        ? "Do not inspect the PPTX as text. Read task.md and sources.json, write plan.json, then run the provided pptx_native.py builder."
        : extension === ".pdf"
          ? "Use the matching extracted .txt file under inputs/ and the aliases in sources.json."
          : "Refer to the file through sources.json instead of reading its bytes.";
    throw Error(
      `workspace_read only accepts UTF-8 text; ${relative} is a binary ${extension} file. ${hint}`,
    );
  }
  const probe = bytes.subarray(0, Math.min(bytes.length, 64 * 1024));
  if (probe.includes(0))
    throw Error(
      `workspace_read only accepts UTF-8 text; ${relative} appears to be binary. Read task.md/sources.json and use workspace_run for binary tools.`,
    );
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(probe);
  } catch {
    throw Error(
      `workspace_read only accepts UTF-8 text; ${relative} is not valid UTF-8. Do not retry the same binary read; use task.md, sources.json or a documented workspace script instead.`,
    );
  }
  const sliced = bytes.subarray(0, Math.min(maxBytes, bytes.length));
  const text = new TextDecoder("utf-8").decode(sliced);
  return bytes.length > maxBytes
    ? `${text}\n\n[workspace_read truncated ${bytes.length - maxBytes} bytes; file total ${bytes.length} bytes]`
    : text;
}

function dockerRunArguments(
  root: string,
  image: string,
  network: "none" | "bridge",
  command: string,
  args: string[],
) {
  return [
    "run",
    "--rm",
    "--network",
    network,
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
    `type=bind,source=${root},target=/workspace`,
    "--workdir",
    "/workspace/project",
    "-e",
    "HOME=/tmp",
    "-e",
    "npm_config_cache=/tmp/npm-cache",
    image,
    command,
    ...args,
  ];
}

export function apply(ctx: Context) {
  const root = path.resolve(process.env.FORMA_WORKSPACE_ROOT || "");
  const sandboxMode = process.env.FORMA_SANDBOX_MODE || "process";
  const containerImage =
    process.env.FORMA_SANDBOX_IMAGE || "forma-agent-sandbox:local";
  const workspaceKind = process.env.FORMA_WORKSPACE_KIND || "web";
  const python = process.env.FORMA_PYTHON;
  const node = process.env.FORMA_NODE || process.execPath;
  const sandboxPath = process.env.PATH || "";
  const selectedPictures = (() => {
    try {
      const value = JSON.parse(
        process.env.FORMA_SLIDE_PICTURE_CONTEXT || "[]",
      );
      return Array.isArray(value)
        ? value.filter(
            (item: any) =>
              typeof item?.slideId === "string" &&
              Number.isInteger(item?.slideIndex) &&
              item.slideIndex >= 0 &&
              /^picture\.\d+$/.test(String(item?.field || "")),
          )
        : [];
    } catch {
      return [];
    }
  })();
  if (!root) throw Error("Missing FORMA_WORKSPACE_ROOT");

  ctx.on("agent/turn-stopping", async ({ agent }) => {
    const required =
      workspaceKind === "slides"
        ? [path.join(root, "final.pptx")]
        : [
            path.join(root, "project/dist/index.html"),
            path.join(root, "project/index.html"),
          ];
    for (const target of required) {
      const info = await stat(target).catch(() => null);
      if (info?.isFile() && info.size > 0) return;
    }
    const count = continuationCounts.get(agent) || 0;
    if (count >= 2) return;
    continuationCounts.set(agent, count + 1);
    agent.steer(
      createUserMessage({
        content: [
          {
            type: "text",
            text:
              workspaceKind === "slides"
                ? "The host completion audit found no final.pptx. Continue the current task now. Do not answer with a plan or progress summary. Build, validate, and submit the actual PowerPoint file."
                : "The host completion audit found no runnable project entry point. Continue the current web/game task now. Do not answer with a plan or progress summary. Create project/dist/index.html or project/index.html, implement the primary interaction, and submit the actual files.",
          },
        ],
        source: { kind: "user" },
      }),
    );
  });

  const runSlidesPython = async (
    commandArgs: string[],
    signal: AbortSignal,
  ) => {
    validateCommandArguments(root, commandArgs);
    try {
      if (sandboxMode === "docker") {
        return await execute(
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
            `type=bind,source=${root},target=/workspace`,
            "--workdir",
            "/workspace",
            "-e",
            "HOME=/tmp",
            "-e",
            "PYTHONUTF8=1",
            "-e",
            "PYTHONIOENCODING=utf-8",
            containerImage,
            "python3",
            ...commandArgs,
          ],
          {
            timeout: 10 * 60 * 1000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
            signal,
          },
        );
      }
      if (!python) throw Error("Presentation Python runtime is not configured");
      return await execute(python, commandArgs, {
        cwd: root,
        env: {
          PATH: sandboxPath,
          SystemRoot: process.env.SystemRoot,
          WINDIR: process.env.WINDIR,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          HOME: root,
          USERPROFILE: root,
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
        },
        timeout: 10 * 60 * 1000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        signal,
      });
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & {
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        killed?: boolean;
      };
      const stderr = String(failure.stderr || "")
        .trim()
        .slice(-1600);
      const stdout = String(failure.stdout || "")
        .trim()
        .slice(-800);
      throw Error(
        `Workspace command failed${failure.killed ? " after timeout" : ""}${failure.code ? ` (exit ${String(failure.code)})` : ""}.` +
          `${stderr ? `\nstderr:\n${stderr}` : ""}` +
          `${stdout ? `\nstdout:\n${stdout}` : ""}`,
      );
    }
  };

  ctx.tools.register(
    defineTool({
      name: "workspace_list",
      description:
        "List files under the isolated task workspace. Paths are workspace-relative.",
      parameters: {
        path: {
          type: "string",
          description: "Relative directory, or '.' for the workspace root",
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        const target = safePath(root, String(args.path || "."));
        const entries = await readdir(target, { withFileTypes: true });
        return entries
          .slice(0, 1000)
          .map((entry) => (entry.isDirectory() ? entry.name + "/" : entry.name))
          .join("\n");
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: "workspace_read",
      description: "Read a UTF-8 text file from the isolated task workspace.",
      parameters: {
        path: { type: "string", required: true },
        maxBytes: {
          type: "number",
          description: "Defaults to 4000000 and may not exceed 4000000",
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        const limit = Math.min(4_000_000, Number(args.maxBytes || 4_000_000));
        const relative = String(args.path);
        const bytes = await readFile(safePath(root, relative));
        return decodeWorkspaceText(bytes, relative, limit);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: "workspace_write",
      description:
        "Create or replace a UTF-8 file inside the isolated task workspace.",
      parameters: {
        path: { type: "string", required: true },
        content: { type: "string", required: true },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        const bytes = Buffer.from(String(args.content), "utf8");
        if (bytes.length > 4 * 1024 * 1024)
          throw Error("File exceeds 4MB workspace write limit");
        const target = safePath(root, args.path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes);
        return `Wrote ${bytes.length} bytes to ${args.path}`;
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: "workspace_run",
      description:
        workspaceKind === "slides"
          ? "Run a Python script inside the isolated presentation workspace. This tool cannot execute a shell or an arbitrary executable."
          : "Run Node syntax checking inside the isolated web workspace. This tool cannot execute Python, a shell or an arbitrary executable.",
      parameters: {
        program: {
          type: "string",
          required: true,
          description: "python or node",
        },
        args: {
          type: "string",
          description:
            'JSON array of command arguments, for example ["script.py"]',
        },
        cwd: {
          type: "string",
          description: "Workspace-relative directory; defaults to root",
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        const requested = String(args.program);
        const program =
          requested === "python" && workspaceKind === "slides"
            ? python
            : requested === "node" && workspaceKind === "web"
              ? node
              : null;
        if (!program)
          throw Error(
            workspaceKind === "slides"
              ? "Presentation workspaces only allow Python scripts"
              : "Web workspaces only allow `node --check <file>`; do not run Python or script files",
          );
        let commandArgs: string[] = [];
        if (args.args) {
          try {
            commandArgs = JSON.parse(String(args.args));
          } catch {
            throw Error("args must be a JSON string array");
          }
          if (
            !Array.isArray(commandArgs) ||
            commandArgs.length > 50 ||
            commandArgs.some(
              (arg) => typeof arg !== "string" || arg.length > 2000,
            )
          )
            throw Error("Invalid command arguments");
        }
        validateCommandArguments(root, commandArgs);
        if (
          requested === "python" &&
          commandArgs.some((arg) => arg === "-c" || arg === "-m")
        )
          throw Error(
            "Python inline modules are disabled; write a workspace script and run that file",
          );
        if (
          requested === "node" &&
          !(
            commandArgs.length === 2 &&
            commandArgs[0] === "--check" &&
            !commandArgs[1].startsWith("-")
          )
        )
          throw Error(
            "In web workspaces node is restricted to `node --check <file>`; use the host browser check instead of running your own script",
          );
        const cwd = safePath(root, String(args.cwd || "."));
        if (requested === "python") {
          if (!commandArgs.length || commandArgs[0].startsWith("-"))
            throw Error(
              "Python must run a concrete workspace script such as `python scripts/build_final.py`",
            );
          let scriptArg = commandArgs[0];
          const resolveScript = (value: string) => {
            const resolved = path.resolve(cwd, value);
            if (resolved !== root && !resolved.startsWith(root + path.sep))
              throw Error("Python script path escapes the workspace");
            return resolved;
          };
          let scriptPath = resolveScript(scriptArg);
          let scriptInfo = await stat(scriptPath).catch(() => null);
          if (!scriptInfo?.isFile() && !path.extname(scriptArg)) {
            const withExtension = resolveScript(scriptArg + ".py");
            const withExtensionInfo = await stat(withExtension).catch(
              () => null,
            );
            if (withExtensionInfo?.isFile()) {
              scriptArg += ".py";
              scriptPath = withExtension;
              scriptInfo = withExtensionInfo;
            }
          }
          if (!scriptInfo?.isFile())
            throw Error(
              `Python script not found: ${scriptArg}. Use workspace_list to inspect scripts/ and pass the exact relative path.`,
            );
          commandArgs[0] = scriptArg;
        }
        let result: { stdout: string; stderr: string };
        try {
          if (sandboxMode === "docker") {
            const relativeCwd =
              path.relative(root, cwd).split(path.sep).join("/") || ".";
            const containerProgram =
              requested === "python" ? "python3" : "node";
            result = await execute(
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
                `type=bind,source=${root},target=/workspace`,
                "--workdir",
                `/workspace/${relativeCwd}`,
                "-e",
                "HOME=/tmp",
                "-e",
                "PYTHONUTF8=1",
                "-e",
                "PYTHONIOENCODING=utf-8",
                containerImage,
                containerProgram,
                ...commandArgs,
              ],
              {
                timeout: 10 * 60 * 1000,
                maxBuffer: 4 * 1024 * 1024,
                windowsHide: true,
              },
            );
          } else {
            result = await execute(program, commandArgs, {
              cwd,
              env: {
                PATH: sandboxPath,
                SystemRoot: process.env.SystemRoot,
                WINDIR: process.env.WINDIR,
                TEMP: process.env.TEMP,
                TMP: process.env.TMP,
                HOME: root,
                USERPROFILE: root,
                PYTHONUTF8: "1",
                PYTHONIOENCODING: "utf-8",
              },
              timeout: 10 * 60 * 1000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
            });
          }
        } catch (error) {
          const failure = error as NodeJS.ErrnoException & {
            stdout?: string | Buffer;
            stderr?: string | Buffer;
            killed?: boolean;
          };
          const stderr = String(failure.stderr || "")
            .trim()
            .slice(-1600);
          const stdout = String(failure.stdout || "")
            .trim()
            .slice(-800);
          throw Error(
            `Workspace command failed${failure.killed ? " after timeout" : ""}${failure.code ? ` (exit ${String(failure.code)})` : ""}.` +
              `${stderr ? `\nstderr:\n${stderr}` : ""}` +
              `${stdout ? `\nstdout:\n${stdout}` : ""}`,
          );
        }
        return JSON.stringify({
          exitCode: 0,
          stdout: result.stdout.slice(-100_000),
          stderr: result.stderr.slice(-100_000),
        });
      },
    }),
  );

  if (workspaceKind === "web") {
    ctx.tools.register(
      defineTool({
        name: "workspace_install",
        description:
          "Install explicitly named npm packages inside the isolated project sandbox. Package lifecycle scripts are disabled. Use only when a plain HTML/CSS/JS implementation would be materially worse.",
        parameters: {
          packages: {
            type: "string",
            required: true,
            description:
              "Space-separated package specs, for example react@19 react-dom@19 vite@7",
          },
        },
        output: {
          schema: { type: "string" },
          render: (_args, value) => [{ type: "text", text: value }],
        },
        async execute(args, exec) {
          exec.signal.throwIfAborted();
          if (sandboxMode !== "docker")
            throw Error(
              "Dependency installation requires FORMA_SANDBOX_MODE=docker",
            );
          const specs = String(args.packages || "")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          if (
            specs.length < 1 ||
            specs.length > 20 ||
            specs.some(
              (spec) =>
                spec.length > 120 ||
                !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:@[a-z0-9.^~*+-]+)?$/i.test(
                  spec,
                ),
            )
          )
            throw Error("Invalid package specification");
          const result = await execute(
            "docker",
            dockerRunArguments(root, containerImage, "bridge", "npm", [
              "install",
              "--ignore-scripts",
              "--no-audit",
              "--no-fund",
              ...specs,
            ]),
            {
              timeout: 10 * 60 * 1000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
            },
          );
          return JSON.stringify({
            exitCode: 0,
            stdout: result.stdout.slice(-100_000),
            stderr: result.stderr.slice(-100_000),
          });
        },
      }),
    );
    ctx.tools.register(
      defineTool({
        name: "workspace_build",
        description:
          "Run an npm build script in the project sandbox with network disabled.",
        parameters: {
          script: {
            type: "string",
            description: "package.json script name; defaults to build",
          },
        },
        output: {
          schema: { type: "string" },
          render: (_args, value) => [{ type: "text", text: value }],
        },
        async execute(args, exec) {
          exec.signal.throwIfAborted();
          if (sandboxMode !== "docker")
            throw Error("Sandboxed builds require FORMA_SANDBOX_MODE=docker");
          const script = String(args.script || "build");
          if (!/^[A-Za-z0-9:_-]{1,40}$/.test(script))
            throw Error("Invalid npm script name");
          const result = await execute(
            "docker",
            dockerRunArguments(root, containerImage, "none", "npm", [
              "run",
              script,
            ]),
            {
              timeout: 10 * 60 * 1000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
            },
          );
          return JSON.stringify({
            exitCode: 0,
            stdout: result.stdout.slice(-100_000),
            stderr: result.stderr.slice(-100_000),
          });
        },
      }),
    );
  }

  if (workspaceKind === "slides") {
    ctx.tools.register(
      defineTool({
        name: "workspace_submit_plan",
        description:
          "Preferred one-call PPT completion: write a complete JSON plan, build final.pptx with the trusted template, and validate it. For paper figures use an image object with source-pdf-N and a normalized crop box around the actual figure.",
        parameters: {
          plan: {
            type: "string",
            required: true,
            description:
              'Complete JSON object such as {"title":"...","slides":[{"layout":"cover","title":"...","subtitle":["..."]},{"layout":"content","title":"...","body":["..."],"image":{"alias":"source-pdf-1","crop":{"x":0.1,"y":0.1,"width":0.8,"height":0.4}}}]}',
          },
        },
        output: {
          schema: { type: "string" },
          render: (_args, value) => [{ type: "text", text: value }],
        },
        async execute(args, exec) {
          exec.signal.throwIfAborted();
          let plan: any;
          try {
            plan = JSON.parse(String(args.plan));
          } catch {
            throw Error(
              "plan must be complete valid JSON. Do not use Markdown fences or partial output.",
            );
          }
          if (
            !plan ||
            !Array.isArray(plan.slides) ||
            plan.slides.length < 1 ||
            plan.slides.length > 30 ||
            plan.slides.some(
              (slide: any) =>
                !slide ||
                typeof slide !== "object" ||
                typeof slide.layout !== "string" ||
                typeof slide.title !== "string" ||
                !validPlanImageCrop(slide.image),
            )
          )
            throw Error(
              "plan must contain 1-30 slides with layout and title fields.",
            );
          let aliases: string[] = [];
          let pdfAliases: string[] = [];
          try {
            const sources = JSON.parse(
              await readFile(path.join(root, "sources.json"), "utf8"),
            );
            pdfAliases = (
              Array.isArray(sources.pdfAssets) ? sources.pdfAssets : []
            )
              .map((asset: any) => String(asset?.alias || ""))
              .filter(Boolean);
            aliases = [
              ...(Array.isArray(sources.pdfAssets) ? sources.pdfAssets : []),
              ...(Array.isArray(sources.imageAssets)
                ? sources.imageAssets
                : []),
            ]
              .map((asset: any) => String(asset?.alias || ""))
              .filter(Boolean);
          } catch {}
          const usedAliases = plan.slides
            .map((slide: any) => planImageAlias(slide.image))
            .filter((alias: string) => aliases.includes(alias));
          if (
            process.env.FORMA_REQUIRE_SOURCE_IMAGES === "1" &&
            aliases.length &&
            !usedAliases.length
          )
            throw Error(
              `The user requires original source figures. Put at least one of these aliases into a slide image field: ${aliases.slice(0, 12).join(", ")}.`,
            );
          if (
            process.env.FORMA_REQUIRE_SOURCE_IMAGES === "1" &&
            pdfAliases.length &&
            !hasCroppedPdfFigure(plan, pdfAliases)
          )
            throw Error(
              "A full PDF page is not an acceptable paper figure. Use an image object with a source-pdf-N alias and a normalized crop around the actual chart or diagram.",
            );
          await writeFile(
            path.join(root, "plan.json"),
            JSON.stringify(plan, null, 2),
            "utf8",
          );
          const build = await runSlidesPython(
            [
              "scripts/pptx_native.py",
              "build",
              "template.pptx",
              "plan.json",
              "sources.json",
              "final.pptx",
            ],
            exec.signal,
          );
          const validation = await runSlidesPython(
            ["scripts/pptx_native.py", "validate", "final.pptx"],
            exec.signal,
          );
          const target = await stat(path.join(root, "final.pptx"));
          if (!target.isFile() || target.size < 4096)
            throw Error("final.pptx was not created correctly");
          exec.concludeTurn();
          return JSON.stringify({
            exitCode: 0,
            build,
            validation,
            sourceImageAliases: usedAliases,
          });
        },
      }),
    );
    if (selectedPictures.length) {
      ctx.tools.register(
        defineTool({
          name: "workspace_crop_picture",
          description:
            "Crop the exact selected picture in the current native PowerPoint, preserving the slide count and all other slide content. Coordinates are normalized to the currently visible picture: x/y are the top-left corner and width/height are the crop size, all between 0 and 1. This tool creates and validates final.pptx.",
          parameters: {
            field: {
              type: "string",
              required: true,
              description: `Selected picture field: ${selectedPictures
                .map((item: any) => item.field)
                .join(", ")}`,
            },
            x: { type: "number", required: true },
            y: { type: "number", required: true },
            width: { type: "number", required: true },
            height: { type: "number", required: true },
          },
          output: {
            schema: { type: "string" },
            render: (_args, value) => [{ type: "text", text: value }],
          },
          async execute(args, exec) {
            exec.signal.throwIfAborted();
            const field = String(args.field || "");
            const selected = selectedPictures.find(
              (item: any) => item.field === field,
            );
            if (!selected)
              throw Error(
                `field must be one of: ${selectedPictures
                  .map((item: any) => item.field)
                  .join(", ")}`,
              );
            const values = [
              Number(args.x),
              Number(args.y),
              Number(args.width),
              Number(args.height),
            ];
            if (values.some((value) => !Number.isFinite(value)))
              throw Error("crop coordinates must be finite numbers");
            const [x, y, width, height] = values;
            if (
              values.some((value) => value < 0 || value > 1) ||
              width < 0.02 ||
              height < 0.02 ||
              x + width > 1.000001 ||
              y + height > 1.000001
            )
              throw Error(
                "crop coordinates must form a visible box inside 0..1 with width and height at least 0.02",
              );
            const pictureIndex = Number(field.slice("picture.".length));
            const finalPath = safePath(root, "final.pptx");
            const finalInfo = await stat(finalPath).catch(() => null);
            const inputPath = finalInfo?.isFile()
              ? finalPath
              : safePath(root, "working.pptx");
            const inputInfo = await stat(inputPath).catch(() => null);
            if (!inputInfo?.isFile() || inputInfo.size < 4096)
              throw Error("working.pptx is missing or invalid");
            const slideIndex = Number(selected.slideIndex);
            const temporary = path.join(
              root,
              "tmp",
              `crop-${Date.now()}-${Math.random().toString(16).slice(2)}.pptx`,
            );
            const result = await runSlidesPython(
              [
                "scripts/pptx_native.py",
                "crop-picture",
                path.relative(root, inputPath),
                String(slideIndex),
                String(pictureIndex),
                String(x),
                String(y),
                String(width),
                String(height),
                path.relative(root, temporary),
              ],
              exec.signal,
            );
            await copyFile(temporary, finalPath);
            const validation = await runSlidesPython(
              ["scripts/pptx_native.py", "validate", "final.pptx"],
              exec.signal,
            );
            const target = await stat(finalPath);
            if (!target.isFile() || target.size < 4096)
              throw Error("cropped final.pptx was not created correctly");
            exec.concludeTurn();
            return JSON.stringify({
              field,
              slideId: selected.slideId,
              pictureIndex,
              crop: { x, y, width, height },
              result: JSON.parse(result.stdout),
              validation: JSON.parse(validation.stdout),
            });
          },
        }),
      );
      ctx.tools.register(
        defineTool({
          name: "workspace_resize_picture",
          description:
            "Enlarge or shrink the exact selected picture in the current native PowerPoint while preserving its center, aspect ratio, crop, slide count and all other content. Use scale > 1 to enlarge and scale < 1 to shrink. This tool creates and validates final.pptx.",
          parameters: {
            field: {
              type: "string",
              required: true,
              description: `Selected picture field: ${selectedPictures
                .map((item: any) => item.field)
                .join(", ")}`,
            },
            scale: {
              type: "number",
              required: true,
              description: "Size multiplier between 0.1 and 5",
            },
          },
          output: {
            schema: { type: "string" },
            render: (_args, value) => [{ type: "text", text: value }],
          },
          async execute(args, exec) {
            exec.signal.throwIfAborted();
            const field = String(args.field || "");
            const selected = selectedPictures.find(
              (item: any) => item.field === field,
            );
            if (!selected)
              throw Error(
                `field must be one of: ${selectedPictures
                  .map((item: any) => item.field)
                  .join(", ")}`,
              );
            const scale = Number(args.scale);
            if (!Number.isFinite(scale) || scale < 0.1 || scale > 5)
              throw Error("scale must be between 0.1 and 5");
            if (Math.abs(scale - 1) < 1e-9)
              throw Error("scale must change the current picture size");
            const pictureIndex = Number(field.slice("picture.".length));
            const finalPath = safePath(root, "final.pptx");
            const finalInfo = await stat(finalPath).catch(() => null);
            const inputPath = finalInfo?.isFile()
              ? finalPath
              : safePath(root, "working.pptx");
            const inputInfo = await stat(inputPath).catch(() => null);
            if (!inputInfo?.isFile() || inputInfo.size < 4096)
              throw Error("working.pptx is missing or invalid");
            const slideIndex = Number(selected.slideIndex);
            const temporary = path.join(
              root,
              "tmp",
              `resize-${Date.now()}-${Math.random().toString(16).slice(2)}.pptx`,
            );
            const result = await runSlidesPython(
              [
                "scripts/pptx_native.py",
                "resize-picture",
                path.relative(root, inputPath),
                String(slideIndex),
                String(pictureIndex),
                String(scale),
                path.relative(root, temporary),
              ],
              exec.signal,
            );
            await copyFile(temporary, finalPath);
            const validation = await runSlidesPython(
              ["scripts/pptx_native.py", "validate", "final.pptx"],
              exec.signal,
            );
            const target = await stat(finalPath);
            if (!target.isFile() || target.size < 4096)
              throw Error("resized final.pptx was not created correctly");
            exec.concludeTurn();
            return JSON.stringify({
              field,
              slideId: selected.slideId,
              pictureIndex,
              scale,
              result: JSON.parse(result.stdout),
              validation: JSON.parse(validation.stdout),
            });
          },
        }),
      );
    }
  }

  ctx.tools.register(
    defineTool({
      name: "workspace_submit",
      description:
        "Submit the completed workspace only after the required artifact exists. The host verifies the entry point before accepting it.",
      parameters: {
        summary: {
          type: "string",
          description: "Short summary of the delivered result and checks run",
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        if (workspaceKind === "slides") {
          const target = safePath(root, "final.pptx");
          const info = await stat(target).catch(() => null);
          if (!info?.isFile() || info.size < 4096)
            throw Error(
              "final.pptx does not exist or is too small. Create and validate the actual presentation before submitting.",
            );
          if (process.env.FORMA_REQUIRE_SOURCE_IMAGES === "1") {
            let aliases: string[] = [];
            let pdfAliases: string[] = [];
            try {
              const sources = JSON.parse(
                await readFile(safePath(root, "sources.json"), "utf8"),
              );
              pdfAliases = (
                Array.isArray(sources.pdfAssets) ? sources.pdfAssets : []
              )
                .map((asset: any) => String(asset?.alias || ""))
                .filter(Boolean);
              aliases = [
                ...(Array.isArray(sources.pdfAssets) ? sources.pdfAssets : []),
                ...(Array.isArray(sources.imageAssets)
                  ? sources.imageAssets
                  : []),
              ]
                .map((asset: any) => String(asset?.alias || ""))
                .filter(Boolean);
            } catch {
              throw Error(
                "sources.json is unreadable; do not submit the presentation.",
              );
            }
            if (aliases.length) {
              let used: string[] = [],
                plan: any;
              try {
                plan = JSON.parse(
                  await readFile(safePath(root, "plan.json"), "utf8"),
                );
                used = (Array.isArray(plan.slides) ? plan.slides : [])
                  .map((slide: any) => planImageAlias(slide?.image))
                  .filter((alias: string) => aliases.includes(alias));
              } catch {
                throw Error(
                  "The user requires original source figures. Write plan.json with at least one source-pdf-N/image alias in a slide image field, rebuild final.pptx, validate it, then submit again.",
                );
              }
              if (!used.length)
                throw Error(
                  `The user requires original source figures. plan.json must use at least one of these aliases in a slide image field: ${aliases.slice(0, 12).join(", ")}. Rebuild final.pptx and validate it before submitting.`,
                );
              if (pdfAliases.length && !hasCroppedPdfFigure(plan, pdfAliases))
                throw Error(
                  "A full PDF page is not an acceptable paper figure. Rebuild with a cropped source-pdf-N figure before submitting.",
                );
            }
          }
        } else {
          const candidates = [
            safePath(root, "project/dist/index.html"),
            safePath(root, "project/index.html"),
          ];
          let found = false;
          for (const target of candidates) {
            const info = await stat(target).catch(() => null);
            if (info?.isFile() && info.size > 0) found = true;
          }
          if (!found)
            throw Error(
              "The web project has no project/dist/index.html or project/index.html entry point.",
            );
        }
        const summary = String(args.summary || "Workspace submitted").slice(
          0,
          2000,
        );
        exec.concludeTurn();
        return `Workspace artifact verified and submitted. ${summary}`;
      },
    }),
  );
}
