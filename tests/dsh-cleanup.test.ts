import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  readdir,
  rm,
  symlink,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  createRunDirectory,
  removeRunDirectory,
} from "../src/dsh/run-directory.js";

test("DSH cleanup removes only its completed private directory and is idempotent", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "forma-cleanup-"));
  try {
    const current = await createRunDirectory(base),
      other = await createRunDirectory(base);
    await mkdir(path.join(current.directory, "home", "sessions"), {
      recursive: true,
    });
    await writeFile(
      path.join(current.directory, "home", "sessions", "private.txt"),
      "private-context",
    );
    await writeFile(path.join(other.directory, "keep.txt"), "other-task");
    await removeRunDirectory(current);
    await removeRunDirectory(current);
    assert.deepEqual(await readdir(current.root), [
      path.basename(other.directory),
    ]);
    assert.equal(
      await readFile(path.join(other.directory, "keep.txt"), "utf8"),
      "other-task",
    );
    await removeRunDirectory(other);
  } finally {
    await safeRemove(base);
  }
});

test("DSH cleanup rejects out-of-root, parent, unrecognized and redirected targets", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "forma-cleanup-"));
  try {
    const current = await createRunDirectory(base);
    const outside = path.join(base, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "keep.txt"), "untouched");
    for (const directory of [
      base,
      current.root,
      outside,
      path.join(current.root, "not-a-run"),
    ])
      await assert.rejects(
        removeRunDirectory({ root: current.root, directory }),
        /direct run/,
      );
    const link = path.join(current.root, "run-redirected");
    await symlink(
      outside,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    await assert.rejects(
      removeRunDirectory({ root: current.root, directory: link }),
      /redirected/,
    );
    assert.equal(
      await readFile(path.join(outside, "keep.txt"), "utf8"),
      "untouched",
    );
    // Also reject a replacement of the original root itself.
    const alias = path.join(base, "alias");
    await symlink(
      current.root,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    await assert.rejects(
      removeRunDirectory({
        root: alias,
        directory: path.join(alias, path.basename(current.directory)),
      }),
      /redirected/,
    );
    await removeRunDirectory(current);
  } finally {
    await safeRemove(base);
  }
});

async function safeRemove(base: string) {
  const resolved = await realpath(base);
  assert.equal(path.dirname(resolved), await realpath(os.tmpdir()));
  assert.match(path.basename(resolved), /^forma-cleanup-/);
  await rm(resolved, { recursive: true, force: true });
}
