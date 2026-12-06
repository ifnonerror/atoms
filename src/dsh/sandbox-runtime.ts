import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function resolvePython() {
  if (process.env.PYTHON_EXE) return process.env.PYTHON_EXE;
  const command = process.platform === "win32" ? "where.exe" : "which";
  const candidates =
    process.platform === "win32"
      ? ["python.exe", "python"]
      : ["python3", "python"];
  for (const candidate of candidates) {
    try {
      const output = execFileSync(command, [candidate], {
        encoding: "utf8",
        windowsHide: true,
      })
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (output) return output;
    } catch {
      // Try the next common executable name.
    }
  }
  return null;
}

/** Runtime shims give sandboxed agents stable `python` commands without inheriting secrets. */
export async function prepareSandboxRuntime(directory: string) {
  const bin = path.join(directory, "bin");
  await mkdir(bin, { recursive: true });
  const temp = await mkdtemp(path.join(os.tmpdir(), "forma-agent-temp-"));
  const python = resolvePython();
  if (python) {
    if (process.platform === "win32") {
      const content = `@echo off\r\n"${python}" %*\r\n`;
      await Promise.all([
        writeFile(path.join(bin, "python.cmd"), content),
        writeFile(path.join(bin, "python3.cmd"), content),
      ]);
    } else {
      const content = `#!/bin/sh\nexec "${python}" "$@"\n`;
      await Promise.all([
        writeFile(path.join(bin, "python"), content),
        writeFile(path.join(bin, "python3"), content),
      ]);
      await Promise.all([
        chmod(path.join(bin, "python"), 0o755),
        chmod(path.join(bin, "python3"), 0o755),
      ]);
    }
  }
  return {
    python,
    temp,
    path: bin + path.delimiter + (process.env.PATH || process.env.Path || ""),
  };
}
