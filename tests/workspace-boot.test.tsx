import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceBoot, loadWorkspace } from "../src/web/workspace-boot.js";

test("boot distinguishes loading and failed lookup from an empty or unconfigured workspace", () => {
  const loading = renderToStaticMarkup(<WorkspaceBoot onRetry={() => {}} />);
  assert.match(loading, /role="status"/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /正在打开工作空间/);
  assert.doesNotMatch(
    loading,
    /还没有作品|模型待配置|从第一个想法开始|<textarea|<button/,
  );
  const failed = renderToStaticMarkup(
    <WorkspaceBoot error="连接中断" onRetry={() => {}} />,
  );
  assert.match(failed, /role="alert"/);
  assert.match(failed, /重新连接/);
  assert.match(failed, /不代表项目已丢失/);
  assert.doesNotMatch(failed, /模型待配置|<textarea/);
});

test("boot snapshot waits for the requested project rather than returning partial empty state", async () => {
  const calls: string[] = [];
  let release!: (value: unknown) => void;
  let settled = false;
  const pending = loadWorkspace(async (route, method, body) => {
    calls.push(route);
    if (route === "/session") {
      assert.equal(method, "POST");
      assert.deepEqual(body, {});
      return {};
    }
    if (route === "/config") return { modelReady: true };
    if (route === "/projects") return [{ id: "p" }];
    return new Promise((r) => {
      release = r;
    });
  }, "p").then((value) => {
    settled = true;
    return value;
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false);
  assert.deepEqual(calls, ["/session", "/config", "/projects", "/projects/p"]);
  release({ id: "p", artifact: { title: "saved" } });
  assert.equal((await pending).current.id, "p");
});

test("boot failures stay failures and an explicit retry performs a new lookup", async () => {
  const request = async (route: string) => {
    if (route === "/projects/p") throw Error("项目不可用");
    return route === "/projects" ? [] : {};
  };
  await assert.rejects(loadWorkspace(request, "p"), /项目不可用/);
  const snapshot = await loadWorkspace(
    async (route) => (route === "/projects" ? [] : {}),
    null,
  );
  assert.deepEqual(snapshot.projects, []);
  assert.equal(snapshot.current, null);
});
