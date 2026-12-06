import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { browserCheck } from "../src/dsh/browser-check.js";

async function fixture(appJs: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "forma-browser-check-"));
  await mkdir(path.join(root, "project"), { recursive: true });
  await writeFile(
    path.join(root, "project", "index.html"),
    '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>QA</title></head><body><main><h1>任务</h1><form id="f"><input id="q"><button type="submit">添加</button></form><ul id="list"></ul></main><script src="app.js"></script></body></html>',
  );
  await writeFile(path.join(root, "project", "app.js"), appJs);
  return root;
}

test(
  "browser check proves form interaction, namespaced persistence and reload recovery",
  { timeout: 45000 },
  async () => {
    const root = await fixture(`
    const key = "qa:items";
    let items = [];
    const list = document.querySelector("#list");
    function render() {
      list.innerHTML = "";
      for (const text of items) {
        const li = document.createElement("li");
        li.textContent = text;
        list.append(li);
      }
    }
    document.querySelector("#f").addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = document.querySelector("#q");
      if (!input.value.trim()) return;
      items.push(input.value.trim());
      render();
      await window.projectData.set(key, items);
    });
    window.projectData.get(key).then((value) => {
      items = Array.isArray(value) ? value : [];
      render();
    });
  `);
    try {
      const result = await browserCheck(
        root,
        "制作可新增任务并刷新恢复的待办应用",
      );
      assert.equal(result.ok, true, result.errors.join("; "));
      assert.equal(result.interactions.primaryInputFound, true);
      assert.equal(result.interactions.observableResult, true);
      assert.equal(result.interactions.persistedAfterReload, true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "game QA ignores a disabled pause control and uses the enabled start control",
  { timeout: 45000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forma-game-qa-"));
    await mkdir(path.join(root, "project"), { recursive: true });
    await writeFile(
      path.join(root, "project", "index.html"),
    '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Game</title></head><body><h1>小游戏</h1><button disabled>暂停</button><button id="start">开始</button><canvas id="game" width="320" height="200"></canvas><script src="app.js"></script></body></html>',
    );
    await writeFile(
      path.join(root, "project", "app.js"),
      `let frame = 0;
     document.querySelector("#start").addEventListener("click", () => {
       setInterval(() => {
         const context = document.querySelector("#game").getContext("2d");
         context.fillStyle = frame++ % 2 ? "#123" : "#321";
         context.fillRect(0, 0, 320, 200);
       }, 50);
     });`,
    );
    try {
      const result = await browserCheck(root, "制作一个可以开始的游戏");
      assert.equal(result.ok, true, result.errors.join("; "));
      assert.equal(result.interactions.observableResult, true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "browser check rejects a control that looks interactive but changes nothing",
  { timeout: 45000 },
  async () => {
    const root = await fixture(`
    document.querySelector("#f").addEventListener("submit", (event) => {
      event.preventDefault();
    });
  `);
    try {
      const result = await browserCheck(root, "制作可新增任务的应用");
      assert.equal(result.ok, false);
      assert.match(result.errors.join(" "), /没有产生可观察结果/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "browser check treats a visible persistence failure as a failed build",
  { timeout: 45000 },
  async () => {
    const root = await fixture(`
    document.body.insertAdjacentHTML(
      "beforeend",
      "<p id='status'>读取最高分失败：projectData 不可用</p>",
    );
  `);
    try {
      const result = await browserCheck(root, "保存并刷新恢复最高分");
      assert.equal(result.ok, false);
      assert.match(result.errors.join(" "), /持久化读取或保存失败/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
