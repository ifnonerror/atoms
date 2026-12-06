import { lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";

/** A private disposable directory, not an OS isolation boundary. */
export async function createRunDirectory(dataDirectory: string) {
  const parent = path.resolve(dataDirectory, "dsh-runs");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const root = await realpath(parent);
  const directory = await mkdtemp(path.join(root, "run-"));
  return { root, directory };
}

/** Call only after DSH close() confirms actual process exit (or before it starts).
 * Reject redirected paths before recursive removal. Never scan historical runs.
 */
export async function removeRunDirectory(run: {
  root: string;
  directory: string;
}) {
  const root = path.resolve(run.root),
    directory = path.resolve(run.directory);
  if (
    path.dirname(directory) !== root ||
    !/^run-[a-zA-Z0-9]+$/.test(path.basename(directory))
  )
    throw Error("DSH cleanup target is not a direct run directory");
  if ((await realpath(root)) !== root)
    throw Error("DSH cleanup root was redirected");
  let entry;
  try {
    entry = await lstat(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (
    entry.isSymbolicLink() ||
    !entry.isDirectory() ||
    (await realpath(directory)) !== directory
  )
    throw Error("DSH cleanup target was redirected");
  await rm(directory, {
    recursive: true,
    force: false,
    maxRetries: 4,
    retryDelay: 200,
  });
}
