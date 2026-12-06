import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire, isBuiltin } from "node:module";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { MODEL_STREAM_IDLE_TIMEOUT_MS } from "../limits.js";
/** Trusted deployment composition: disable all stock executable tools and automatic paid retries. */
export async function writeDshProfile(
  directory: string,
  model: string,
  baseURL: string,
  nativePptx = false,
  sandboxMode = false,
) {
  await mkdir(directory, { recursive: true });
  const plugin = path.join(directory, "artifact-plugin.mjs");
  const nativePlugin = path.join(directory, "native-pptx-plugin.mjs");
  const workspacePlugin = path.join(directory, "workspace-plugin.mjs");
  await build({
    entryPoints: [path.resolve("src/dsh/artifact-plugin.ts")],
    outfile: plugin,
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "trusted-package-paths",
        setup(builder) {
          // DATA_DIR may be outside the checkout (e.g. /data in Docker). Resolve trusted
          // dependencies at composition time, never relative to a model/job directory.
          const require = createRequire(import.meta.url);
          builder.onResolve({ filter: /^[^./]/ }, (args) =>
            args.kind === "entry-point" || path.isAbsolute(args.path)
              ? undefined
              : {
                  path: isBuiltin(args.path)
                    ? args.path
                    : pathToFileURL(require.resolve(args.path)).href,
                  external: true,
                },
          );
        },
      },
    ],
  });
  if (nativePptx)
    await build({
      entryPoints: [path.resolve("src/dsh/native-pptx-plugin.ts")],
      outfile: nativePlugin,
      bundle: true,
      platform: "node",
      format: "esm",
      plugins: [
        {
          name: "trusted-package-paths",
          setup(builder) {
            const require = createRequire(import.meta.url);
            builder.onResolve({ filter: /^[^./]/ }, (args) =>
              args.kind === "entry-point" || path.isAbsolute(args.path)
                ? undefined
                : {
                    path: isBuiltin(args.path)
                      ? args.path
                      : pathToFileURL(require.resolve(args.path)).href,
                    external: true,
                  },
            );
          },
        },
      ],
    });
  if (sandboxMode)
    await build({
      entryPoints: [path.resolve("src/dsh/workspace-plugin.ts")],
      outfile: workspacePlugin,
      bundle: true,
      platform: "node",
      format: "esm",
      plugins: [
        {
          name: "trusted-package-paths",
          setup(builder) {
            const require = createRequire(import.meta.url);
            builder.onResolve({ filter: /^[^./]/ }, (args) =>
              args.kind === "entry-point" || path.isAbsolute(args.path)
                ? undefined
                : {
                    path: isBuiltin(args.path)
                      ? args.path
                      : pathToFileURL(require.resolve(args.path)).href,
                    external: true,
                  },
            );
          },
        },
      ],
    });
  const disabled = [
    "tool-fs",
    "tool-working-directory",
    "persistent-bash",
    "persistent-pwsh",
    "terminal-bash",
    "terminal-pwsh",
    "pty",
    "compaction-basic",
    "image-offload",
    "llm-retry",
    "mcp-resources",
    "session-log-deepseek",
    "plugin-package-inventory-deepseek",
  ];
  const patches: unknown[] = disabled.map((id) => ({ id, disabled: true }));
  patches.push({
    id: "llm-deepseek",
    config: {
      apiKeyEnv: "DEEPSEEK_API_KEY",
      baseURL,
      thinking: "disabled",
      retryPolicy: { mode: "normal", maxRetries: 0 },
      models: [
        {
          id: model,
          contextWindow: 1000000,
          inputModalities: ["text", "image"],
        },
      ],
      streamIdleTimeoutMs: MODEL_STREAM_IDLE_TIMEOUT_MS,
    },
  });
  patches.push({
    id: "agent-loop",
    config: { agents: [], maxParallelToolCalls: 1 },
  });
  if (nativePptx || sandboxMode) {
    patches.push({
      id: "sandbox-policy",
      config: {
        mode: "workspace-write",
        workspaceRoot: directory,
      },
    });
  }
  if (sandboxMode) {
    patches.push({
      insert: [
        { id: "forma-skill", name: "@deepseek-ai/dsh-skill" },
        {
          id: "forma-skill-filesystem",
          name: "@deepseek-ai/dsh-skill-filesystem",
          config: {
            includeDefaultRoots: false,
            customSkillDirs: [path.resolve("skills")],
            watch: false,
          },
        },
        {
          id: "forma-skill-tool",
          name: "@deepseek-ai/dsh-tool-skill",
          config: { catalogDescriptionMaxLength: 500 },
        },
        {
          id: "forma-repeat-tool-guard",
          name: "@deepseek-ai/dsh-repeat-tool-reminder",
          config: { thresholds: [2, 3, 5], include: ["workspace_run"] },
        },
        { id: "forma-workspace-tools", name: workspacePlugin },
      ],
    });
  } else {
    patches.push({
      insert: [
        nativePptx
          ? { id: "forma-native-pptx", name: nativePlugin }
          : { id: "forma-artifact", name: plugin },
      ],
    });
  }
  const overlay = path.join(directory, "forma.patch.yml");
  await writeFile(overlay, JSON.stringify(patches, null, 2));
  return overlay;
}
