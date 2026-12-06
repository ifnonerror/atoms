/** Sanitize a source handoff without publishing or changing Git staging. */
import {
  lstat,
  readdir,
  readFile,
  mkdir,
  writeFile,
  realpath,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";

const rootFiles = new Set([
  ".dockerignore",
  ".env.example",
  ".gitignore",
  "Dockerfile",
  "Dockerfile.sandbox",
  "compose.yaml",
  "README.md",
  "index.html",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vite.config.ts",
]);
const sourceDirs = new Set(["src", "tests", "scripts", "docs", "skills"]);
const nestedExtensions = new Set([
  ".ts",
  ".tsx",
  ".mjs",
  ".js",
  ".css",
  ".md",
  ".py",
  ".json",
  ".ps1",
  ".yaml",
  ".yml",
]);
const prohibitedSegments =
  /^(?:\.git|\.data|node_modules|dist|research-evidence|attachments?|uploads?|secrets?|credentials?)$/i;

export function allowedSource(relative: string) {
  if (relative.includes("\\") || path.posix.isAbsolute(relative)) return false;
  const parts = relative.split("/");
  if (
    parts.some(
      (p) => !p || p === "." || p === ".." || prohibitedSegments.test(p),
    )
  )
    return false;
  if (parts.length === 1) return rootFiles.has(relative);
  return (
    sourceDirs.has(parts[0]) &&
    parts.slice(1).every((p) => !p.startsWith(".")) &&
    nestedExtensions.has(path.posix.extname(relative))
  );
}

/** Heuristics only; never a proof that confidential content is absent. Never returns matched secret bytes. */
export function sourceFindings(text: string) {
  const rules: [string, RegExp][] = [
    ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
    ["provider-key", /\bsk-(?:ant-|proj-)[A-Za-z0-9_-]{16,}/],
    [
      "github-token",
      /\b(?:gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,})/,
    ],
    ["aws-access-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
    ["credential-url", /(?:https?|postgres(?:ql)?):\/\/[^\s/@]+:[^\s/@]+@/i],
    [
      "private-preparation-link",
      /(?:feishu\.cn\/(?:wiki|docx)|codex:\/\/threads\/)/i,
    ],
    [
      "confidential-assignment",
      new RegExp(
        [
          "亲爱的" + "候选人",
          "笔试结果" + "回收",
          "ROOT\\s*全栈岗位" + "笔试",
        ].join("|"),
      ),
    ],
  ];
  return rules
    .filter(([, pattern]) => pattern.test(text))
    .map(([code]) => code);
}

export async function packageSource(root = process.cwd()) {
  const absolute = await realpath(root);
  const selected: { path: string; bytes: Buffer }[] = [];
  let excludedCount = 0;
  let bytesTotal = 0;
  const reviewedFixtures: { path: string; reason: string }[] = [];
  const warnings: { path: string; codes: string[] }[] = [];
  async function collect(dir: string, prefix = "") {
    for (const name of (await readdir(dir)).sort()) {
      const relative = prefix ? prefix + "/" + name : name;
      const stat = await lstat(path.join(dir, name));
      if (stat.isSymbolicLink())
        throw Error(`Source package refuses symbolic link: ${relative}`);
      if (stat.isDirectory()) {
        if (
          !prefix
            ? sourceDirs.has(name)
            : !name.startsWith(".") && !prohibitedSegments.test(name)
        )
          await collect(path.join(dir, name), relative);
        else excludedCount++;
      } else if (stat.isFile() && allowedSource(relative)) {
        if (stat.size > 4 * 1024 * 1024)
          throw Error(`Source file exceeds 4MB: ${relative}`);
        if (bytesTotal + stat.size > 16 * 1024 * 1024)
          throw Error("Source package exceeds 16MB input bound");
        const bytes = await readFile(path.join(dir, name));
        bytesTotal += bytes.length;
        if (bytesTotal > 16 * 1024 * 1024)
          throw Error("Source package exceeds 16MB input bound");
        if (bytes.includes(0))
          throw Error(`Binary content rejected in source: ${relative}`);
        let scanText = bytes.toString("utf8");
        const knownExamples: Record<string, string> = {
          ".env.example": "postgresql://" + "user:password@host:5432/forma",
          "scripts/verify-postgres-restart.ts":
            "postgresql://" + "forma_test:local_test_only@127.0.0.1:",
          "tests/live-acceptance.test.ts":
            "https://" + "user:secret@example.com",
          "tests/parser-service.test.ts": "http://" + "user:pass@parser",
        };
        const example = knownExamples[relative];
        if (example && scanText.includes(example)) {
          reviewedFixtures.push({
            path: relative,
            reason:
              "Exact documented placeholder or isolated non-production fixture URL; no general credential exemption",
          });
          scanText = scanText.replaceAll(example, "REVIEWED_NONPRODUCTION_URL");
        }
        const codes = sourceFindings(scanText);
        if (codes.length) warnings.push({ path: relative, codes });
        selected.push({ path: relative, bytes });
      } else excludedCount++;
    }
  }
  await collect(absolute);
  for (const required of [
    "README.md",
    "package.json",
    "package-lock.json",
    "src/server.ts",
    "skills/forma-presentation/SKILL.md",
    "Dockerfile.sandbox",
    ".env.example",
  ]) {
    if (!selected.some((f) => f.path === required))
      throw Error(`Missing required source file: ${required}`);
  }
  // Placeholder URLs and explicit non-AI test credentials can trigger heuristics too.
  // No bypass flag: review/fix accidental credential URLs rather than silently shipping them.
  if (warnings.length)
    throw Error(
      "Source inspection requires review: " +
        warnings.map((f) => `${f.path} (${f.codes.join(",")})`).join("; "),
    );
  const files = selected.map((file) => ({
    path: file.path,
    size: file.bytes.length,
    sha256: createHash("sha256").update(file.bytes).digest("hex"),
  }));
  const digest = createHash("sha256")
    .update(files.map((f) => `${f.path}\0${f.sha256}\n`).join(""))
    .digest("hex");
  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    contentSha256: digest,
    files,
    // Do not publish the names of excluded private files or directories.
    excludedCount,
    exclusionPolicy: "Only reviewed root files and src/tests/scripts/docs source text are included",
    reviewedFixtures,
    privacy:
      "Allowlist plus heuristic scan; manual content review still required. No publication performed.",
    releaseStatus:
      "Not accepted: genuine model, browser/Office, deployment and public-repository gates require separate evidence.",
  };
  const zip = new JSZip();
  for (const file of selected)
    zip.file(file.path, file.bytes, { date: new Date("2026-01-01T00:00:00Z") });
  zip.file("SOURCE-MANIFEST.json", JSON.stringify(manifest, null, 2));
  const archive = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  });
  const out = path.join(absolute, ".data", "source-handoff");
  await mkdir(out, { recursive: true });
  const destination = path.join(
    out,
    `forma-source-${digest.slice(0, 12)}-${randomUUID().slice(0, 8)}.zip`,
  );
  await writeFile(destination, archive, { flag: "wx", mode: 0o600 });
  return {
    destination,
    manifest,
    archiveSha256: createHash("sha256").update(archive).digest("hex"),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  packageSource()
    .then(({ destination, manifest, archiveSha256 }) =>
      console.log(
        JSON.stringify(
          {
            destination,
            fileCount: manifest.files.length,
            archiveSha256,
            status: manifest.releaseStatus,
          },
          null,
          2,
        ),
      ),
    )
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
