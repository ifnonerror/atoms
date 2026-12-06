import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import JSZip from "jszip";
import { createHash } from "node:crypto";
import {
  allowedSource,
  sourceFindings,
  packageSource,
} from "../scripts/package-source.js";

test("source allowlist excludes private/generated files even when not ignored by Git", () => {
  for (const file of [
    ".env",
    ".env.production",
    ".data/input.pptx",
    "research-evidence/plan.md",
    "src/.env",
    "src/uploads/private.md",
    "src/../secret.md",
    "src/a\\b.ts",
    "docs/photo.png",
    "node_modules/lib/index.ts",
  ])
    assert.equal(allowedSource(file), false, file);
  for (const file of [
    ".env.example",
    "src/server.ts",
    "tests/example.test.tsx",
    "docs/setup.md",
    "scripts/helpers/verify.mjs",
  ])
    assert.equal(allowedSource(file), true, file);
  assert.deepEqual(sourceFindings("sk-" + "ant-" + "a".repeat(30)), [
    "provider-key",
  ]);
  assert.ok(
    sourceFindings("https://" + "someone:real-secret@service.example").includes(
      "credential-url",
    ),
  );
  assert.ok(
    sourceFindings("亲爱的" + "候选人").includes("confidential-assignment"),
  );
});

test("source archive contains only reviewed bytes and verifiable hashes; secret scan fails closed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "forma-source-handoff-"));
  try {
    await mkdir(path.join(root, "src"));
    await mkdir(path.join(root, "skills", "forma-presentation"), {
      recursive: true,
    });
    await mkdir(path.join(root, "research-evidence"));
    for (const [file, content] of Object.entries({
      "README.md": "public implementation",
      "package.json": "{}",
      "package-lock.json": "{}",
      "Dockerfile.sandbox": "FROM scratch",
      "skills/forma-presentation/SKILL.md":
        "---\nname: forma-presentation\ndescription: fixture\n---\n",
      ".env.example": "MODEL_API_KEY=",
      "src/server.ts": "export {};",
      ".env": "PRIVATE_TOKEN=must-not-ship",
      "research-evidence/plan.md": "confidential material",
    }))
      await writeFile(path.join(root, file), content);
    const result = await packageSource(root);
    const archive = await readFile(result.destination);
    const zip = await JSZip.loadAsync(archive, { checkCRC32: true });
    assert.ok(!zip.file(".env"));
    assert.ok(!zip.file("research-evidence/plan.md"));
    const manifest = JSON.parse(
      await zip.file("SOURCE-MANIFEST.json")!.async("string"),
    );
    for (const file of manifest.files) {
      const bytes = await zip.file(file.path)!.async("nodebuffer");
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        file.sha256,
      );
    }
    assert.equal(manifest.files.length, 7);
    assert.ok(manifest.excludedCount >= 2);
    assert.equal(manifest.excluded, undefined);
    assert.ok(!JSON.stringify(manifest).includes("plan.md"));
    assert.match(manifest.releaseStatus, /Not accepted/);
    await writeFile(
      path.join(root, "src/server.ts"),
      'const secret="sk-' + "ant-" + "z".repeat(30) + '";',
    );
    await assert.rejects(packageSource(root), /provider-key/);
    await writeFile(path.join(root, "src/server.ts"), "export {};");
    await symlink(
      root,
      path.join(root, "src", "escape"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await assert.rejects(packageSource(root), /symbolic link/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
