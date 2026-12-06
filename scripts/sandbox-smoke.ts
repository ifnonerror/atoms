import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DeepSeekHarness } from "@deepseek-ai/dsh-sdk-client";
import { writeDshProfile } from "../src/dsh/profile.js";
import { prepareSandboxRuntime } from "../src/dsh/sandbox-runtime.js";
import { startDshGateway } from "../src/dsh/gateway.js";
import { modelMaxOutput } from "../src/budget-config.js";
import { writeWindowsDshRuntimeLauncher } from "../src/dsh/windows-runtime.js";

const model = process.env.MODEL_NAME,
  key = process.env.MODEL_API_KEY,
  baseURL = process.env.MODEL_BASE_URL || "https://api.deepseek.com/anthropic";
if (!model || !key) throw Error("MODEL_NAME and MODEL_API_KEY are required");

const directory = path.resolve(
  ".data",
  `sandbox-smoke-${Date.now().toString(36)}`,
);
const skillSmoke = process.env.SKILL_SMOKE === "1";
await mkdir(directory, { recursive: true });
await mkdir(path.join(directory, "tmp"), { recursive: true });
await writeFile(
  path.join(directory, "task.md"),
  skillSmoke
    ? 'Call the skill tool with name "forma-presentation". Create project/index.html with a minimal page, and create skill-evidence.txt containing the exact text FORMA_PRESENTATION_SKILL_LOADED. Call workspace_submit when both files exist.'
    : "Create evidence.txt containing the exact text SANDBOX_SHELL_OK. Run Python once and print PYTHON_OK. Verify both files before finishing.",
);
const runtime = await prepareSandboxRuntime(directory);
const abort = new AbortController();
const gateway = await startDshGateway({
  run: { id: "sandbox-smoke", claim: "sandbox-smoke" },
  signal: abort.signal,
  model,
  key,
  baseURL,
  reserve: async () => {},
});
const overlay = await writeDshProfile(
  directory,
  model,
  gateway.url,
  false,
  true,
);
const dshBin = await writeWindowsDshRuntimeLauncher(directory);
const harness = new DeepSeekHarness({
  profile: "sdk-minimal",
  patches: [overlay],
  ...(dshBin ? { dshBin } : {}),
  dshHome: path.join(directory, "home"),
  processCwd: process.cwd(),
  cwd: directory,
  model,
  maxTokens: modelMaxOutput(),
  initializeTimeoutMs: 30000,
  requestTimeoutMs: 10 * 60 * 1000,
  env: {
    PATH: runtime.path,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: runtime.temp,
    TMP: runtime.temp,
    HOME: directory,
    USERPROFILE: directory,
    DEEPSEEK_API_KEY: gateway.token,
    FORMA_WORKSPACE_ROOT: directory,
    FORMA_WORKSPACE_KIND: skillSmoke ? "web" : "slides",
    FORMA_PYTHON: runtime.python || "",
    FORMA_NODE: process.execPath,
    FORMA_SANDBOX_MODE: process.env.FORMA_SANDBOX_MODE || "process",
    FORMA_SANDBOX_IMAGE:
      process.env.FORMA_SANDBOX_IMAGE || "forma-agent-sandbox:local",
    DSH_SYSTEM_PROMPT: skillSmoke
      ? 'You are testing skill discovery. First call the skill tool with the exact name "forma-presentation". Then create the requested files and call workspace_submit. Do not merely describe the work.'
      : "You are testing an isolated file workspace. Use workspace_write and workspace_run to create files and execute local Python. Actually perform the work; do not merely describe it.",
  },
});
try {
  const result = await harness.run(
    skillSmoke
      ? 'Read task.md. Call the skill tool with name "forma-presentation", create the requested project and evidence files, then call workspace_submit.'
      : "Read task.md. Use workspace_write to create evidence.txt, workspace_run with Python to print PYTHON_OK, then workspace_read to verify evidence.txt before finishing.",
  );
  console.log(
    JSON.stringify(
      {
        directory,
        finishReason: result.finishReason,
        finalResponse: result.finalResponse,
        evidence: await readFile(
          path.join(
            directory,
            skillSmoke ? "skill-evidence.txt" : "evidence.txt",
          ),
          "utf8",
        ).catch(() => null),
        recent:
          result.finishReason === "completed"
            ? undefined
            : result.events.slice(-16),
      },
      null,
      2,
    ),
  );
} finally {
  await harness.close();
  await gateway.close();
}
