import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { browserCheck } from "../src/dsh/browser-check.js";
import {
  generateStructuredWebFallback,
  parseAnthropicSse,
} from "../src/dsh/structured-web-fallback.js";

const directories: string[] = [];
after(async () => {
  await Promise.all(
    directories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

test("structured SSE parser collects text deltas", () => {
  const text = parseAnthropicSse(
    [
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"kind\\":"}}',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"\\"web_app\\"}"}}',
      "",
    ].join("\n\n"),
  );
  assert.equal(text, '{"kind":"web_app"}');
});

test(
  "structured fallback recovers a general browser app after the tool loop fails",
  { timeout: 45_000 },
  async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "forma-structured-web-"),
    );
    directories.push(directory);
    const artifact = {
      kind: "web_app",
      schemaVersion: 1,
      title: "通用恢复应用",
      html: '<main><h1>任务清单</h1><input id="task" placeholder="新任务"><button id="add">添加</button><ul id="list"></ul><p id="state">已准备</p></main>',
      css: "body{font-family:sans-serif;background:#f7f7f5;color:#111}main{max-width:520px;margin:40px auto}input{padding:8px}button{padding:8px 12px}",
      js: `(() => {
        const key = "fallback:tasks";
        const input = document.querySelector("#task");
        const add = document.querySelector("#add");
        const list = document.querySelector("#list");
        let values = [];
        function render() {
          list.replaceChildren(...values.map((value) => {
            const item = document.createElement("li");
            item.textContent = value;
            return item;
          }));
        }
        add.addEventListener("click", async () => {
          const value = input.value.trim();
          if (!value) return;
          values.push(value);
          input.value = "";
          render();
          await window.projectData.set(key, values);
        });
        window.projectData.get(key).then((saved) => {
          values = Array.isArray(saved) ? saved : [];
          render();
        });
      })();`,
    };
    const sse = `data: ${JSON.stringify({
      type: "content_block_delta",
      delta: { type: "text_delta", text: JSON.stringify(artifact) },
    })}\n\n`;
    const fetchImpl = (async () =>
      new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as typeof fetch;
    const recovered = await generateStructuredWebFallback({
      directory,
      gateway: { url: "http://127.0.0.1:9999", token: "test" },
      model: "test-model",
      system: "return JSON",
      messages: [],
      signal: new AbortController().signal,
      fetchImpl,
    });
    assert.equal(recovered.artifact.title, "通用恢复应用");
    assert.match(
      await readFile(path.join(directory, "project/dist/index.html"), "utf8"),
      /通用恢复应用/,
    );
    const checked = await browserCheck(directory, "制作一个可保存任务的网页");
    assert.equal(checked.ok, true, checked.errors.join("; "));
    assert.equal(checked.interactions.persistedAfterReload, true);
  },
);
