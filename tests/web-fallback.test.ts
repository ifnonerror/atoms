import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { browserCheck } from "../src/dsh/browser-check.js";
import { buildFallbackWeb } from "../src/dsh/web-fallback.js";

const directories: string[] = [];
after(async () => {
  await Promise.all(
    directories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

test(
  "deterministic snake fallback produces a playable browser game",
  { timeout: 45_000 },
  async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "forma-snake-"));
    directories.push(directory);
    const built = await buildFallbackWeb(
      directory,
      "做一个贪吃蛇的游戏 网页版本的",
    );
    assert.equal(built.created, true);
    assert.deepEqual(built.files, ["index.html", "styles.css", "app.js"]);
    const html = await readFile(
      path.join(directory, "project/index.html"),
      "utf8",
    );
    const js = await readFile(path.join(directory, "project/app.js"), "utf8");
    assert.match(html, /霓虹贪吃蛇/);
    assert.match(js, /window\.projectData/);
    assert.ok(!js.includes("localStorage"));
    const checked = await browserCheck(
      directory,
      "做一个贪吃蛇的游戏 网页版本的",
    );
    assert.equal(checked.ok, true, checked.errors.join("; "));
    assert.equal(checked.interactions.observableResult, true);
    assert.equal(checked.interactions.mobileHorizontalOverflowPx! <= 24, true);
  },
);

test("web fallback leaves unrelated requests untouched", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "forma-web-fallback-"),
  );
  directories.push(directory);
  const built = await buildFallbackWeb(directory, "制作一个复杂的 CRM 后台");
  assert.equal(built.created, false);
});
