import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Windows console applications in the same process group receive the same
 * CTRL_C_EVENT. Keep the official DSH runtime in its own detached process
 * group while preserving the SDK's JSON-RPC pipes and clean teardown.
 */
export async function writeWindowsDshRuntimeLauncher(
  directory: string,
): Promise<string | undefined> {
  if (
    process.platform !== "win32" ||
    process.env.FORMA_DSH_WINDOWS_WRAPPER === "0"
  )
    return undefined;

  const require = createRequire(import.meta.url);
  const dshBin = require.resolve("@deepseek-ai/dsh/lib/bin.js");
  const launcher = path.join(directory, "dsh-windows-runtime.mjs");
  const source = `
import { spawn } from "node:child_process";

const child = spawn(process.execPath, [${JSON.stringify(dshBin)}, ...process.argv.slice(2)], {
  cwd: process.cwd(),
  env: process.env,
  stdio: ["pipe", "pipe", "pipe"],
  detached: true,
  windowsHide: true,
});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout, { end: false });
child.stderr.pipe(process.stderr, { end: false });
child.stdin.on("error", () => {});

const forward = (signal) => {
  try {
    if (!child.killed) child.kill(signal);
  } catch {}
};
process.on("SIGTERM", () => forward("SIGTERM"));
process.on("SIGINT", () => forward("SIGINT"));
child.once("error", (error) => {
  process.stderr.write("dsh Windows launcher: " + (error.stack || String(error)) + "\\n");
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
`;
  await writeFile(launcher, source, "utf8");
  return launcher;
}
