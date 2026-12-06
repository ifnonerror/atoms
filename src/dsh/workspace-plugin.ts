import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { Context } from "@deepseek-ai/cordis";

const execute = promisify(execFile);
export const name = "forma-workspace-tools";
export const inject = ["tools"];

function safePath(root: string, relative: string) {
  if (!relative || path.isAbsolute(relative))
    throw Error("Workspace path must be relative");
  const resolved = path.resolve(root, relative);
  if (resolved !== root && !resolved.startsWith(root + path.sep))
    throw Error("Workspace path escapes the task root");
  return resolved;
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
  if (!root) throw Error("Missing FORMA_WORKSPACE_ROOT");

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
        const bytes = await readFile(safePath(root, String(args.path)));
        const sliced = bytes.subarray(0, limit);
        const text = new TextDecoder("utf-8", {
          fatal: sliced.length === bytes.length,
        }).decode(sliced);
        return bytes.length > limit
          ? `${text}\n\n[workspace_read truncated ${bytes.length - limit} bytes; file total ${bytes.length} bytes]`
          : text;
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
        let result: { stdout: string; stderr: string };
        if (sandboxMode === "docker") {
          const relativeCwd =
            path.relative(root, cwd).split(path.sep).join("/") || ".";
          const containerProgram = requested === "python" ? "python3" : "node";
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
