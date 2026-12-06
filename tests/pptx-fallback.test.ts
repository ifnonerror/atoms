import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import { buildFallbackPptx } from "../src/dsh/pptx-fallback.js";

const run = promisify(execFile);
const directories: string[] = [];

after(async () => {
  await Promise.all(
    directories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

test("deterministic fallback builds a validated editable PPTX with exact source imagery", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "forma-pptx-fallback-"),
  );
  directories.push(directory);
  await Promise.all([
    mkdir(path.join(directory, "scripts"), { recursive: true }),
    mkdir(path.join(directory, "assets"), { recursive: true }),
    mkdir(path.join(directory, "inputs"), { recursive: true }),
  ]);
  await copyFile(
    path.resolve("scripts/pptx_native.py"),
    path.join(directory, "scripts/pptx_native.py"),
  );
  await run(
    process.platform === "win32" ? "python.exe" : "python3",
    ["scripts/pptx_native.py", "create-template", "template.pptx"],
    { cwd: directory, windowsHide: true },
  );
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=",
    "base64",
  );
  await Promise.all([
    writeFile(path.join(directory, "assets/figure.png"), image),
    writeFile(
      path.join(directory, "inputs/paper.txt"),
      [
        "Reactive Optimizers",
        "",
        "We study a reactive optimizer that rewrites executable optimizer code during training.",
        "The core method combines an analysis agent with an updater in a closed feedback loop.",
        "Results show that the method matches or improves on strong fixed optimizer recipes.",
        "Learning-rate schedules and momentum adapt to training dynamics instead of staying fixed.",
        "The approach remains robust to repeated data corruption and unexpected loss spikes.",
        "Computational cost is limited relative to the saved hyperparameter search and GPU time.",
        "The conclusion suggests reactive optimizers are most useful without a tuned recipe.",
      ].join("\n"),
      "utf8",
    ),
    writeFile(
      path.join(directory, "sources.json"),
      JSON.stringify(
        {
          template: "template.pptx",
          working: "template.pptx",
          requiredOutput: "final.pptx",
          pdfAssets: [
            {
              alias: "source-pdf-1",
              file: "assets/figure.png",
              label: "original figure",
            },
          ],
          inputs: [
            {
              name: "Reactive-Optimizers.pdf",
              path: "inputs/paper.txt",
              mime: "text/plain",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    ),
  ]);

  const result = await buildFallbackPptx(
    { directory },
    "基于论文做组会汇报，并复用论文原图",
  );
  assert.equal(result.created, true);
  assert.ok(result.validation.slides >= 7);
  assert.deepEqual(result.validation.errors, []);

  const plan = JSON.parse(
    await readFile(path.join(directory, "plan.json"), "utf8"),
  );
  assert.equal(plan.title, "Reactive Optimizers");
  assert.ok(
    plan.slides.some(
      (slide: { image?: string }) => slide.image === "source-pdf-1",
    ),
  );
  const zip = await JSZip.loadAsync(
    await readFile(path.join(directory, "final.pptx")),
  );
  assert.ok(
    Object.keys(zip.files).some((name) =>
      /^ppt\/media\/image\d+\.png$/.test(name),
    ),
  );
  const slideXml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  assert.match(slideXml, /Reactive Optimizers/);

  await rm(path.join(directory, "final.pptx"));
  const researchResult = await buildFallbackPptx(
    { directory },
    "研究 Codex 的能力并制作 3 页 PPT",
    {
      id: "research-test",
      question: "OpenAI Codex 的官方定位与主要能力",
      queries: ["OpenAI Codex capabilities"],
      createdAt: new Date().toISOString(),
      status: "complete",
      provider: "test",
      sources: [
        {
          id: "S1",
          title: "Codex documentation",
          url: "https://example.com/codex",
          domain: "example.com",
          publishedAt: null,
          fetchedAt: new Date().toISOString(),
          snippet: "Codex helps developers build software.",
          evidence: [
            "Codex helps developers turn requirements into working software.",
          ],
          contentHash: "a".repeat(64),
          fetched: true,
        },
      ],
      warnings: [],
      stats: {
        queries: 1,
        searchResults: 1,
        fetchedSources: 1,
        evidenceItems: 1,
      },
    },
  );
  assert.equal(researchResult.created, true);
  const researchPlan = JSON.parse(
    await readFile(path.join(directory, "plan.json"), "utf8"),
  );
  assert.equal(researchPlan.slides.length, 3);
  assert.match(JSON.stringify(researchPlan), /\[S1\].*Codex helps developers/);
});
