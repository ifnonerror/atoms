import { test } from "node:test";
import assert from "node:assert/strict";
import { requestApi } from "../src/web/api.js";

const hangingFetch: typeof fetch = async (_url, init) =>
  new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(Error("aborted")));
  });

test("UI requests bound hanging reads without automatic retry", async () => {
  let calls = 0;
  await assert.rejects(
    requestApi("/config", "GET", undefined, {
      timeoutMs: 5,
      fetch: async (...args) => {
        calls++;
        return hangingFetch(...args);
      },
    }),
    /连接超时.*尚未确认最新状态/,
  );
  assert.equal(calls, 1);
});

test("UI mutation timeout explains uncertain submission instead of promising rollback", async () => {
  await assert.rejects(
    requestApi("/projects", "POST", {}, { timeoutMs: 5, fetch: hangingFetch }),
    /操作可能已经提交.*刷新确认/,
  );
});

test("response-body reads share the same timeout boundary", async () => {
  const fetchBody: typeof fetch = async (_url, init) =>
    ({
      ok: true,
      json: () =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () =>
            reject(Error("body aborted")),
          );
        }),
    }) as Response;
  await assert.rejects(
    requestApi("/projects", "GET", undefined, {
      timeoutMs: 5,
      fetch: fetchBody,
    }),
    /连接超时/,
  );
});

test("non-JSON gateway failures and network errors offer actionable recovery", async () => {
  await assert.rejects(
    requestApi("/config", "GET", undefined, {
      fetch: async () => new Response("gateway unavailable", { status: 503 }),
    }),
    /服务响应暂时无法读取.*刷新确认/,
  );
  await assert.rejects(
    requestApi(
      "/projects",
      "POST",
      {},
      {
        fetch: async () => {
          throw new TypeError("Failed to fetch");
        },
      },
    ),
    /操作结果尚未确认/,
  );
});

test("JSON API errors and successful payloads retain their contracts", async () => {
  await assert.rejects(
    requestApi("/config", "GET", undefined, {
      fetch: async () =>
        Response.json({ error: "服务暂不可用" }, { status: 503 }),
    }),
    /服务暂不可用/,
  );
  const payload = await requestApi(
    "/projects",
    "POST",
    { title: "test" },
    {
      fetch: async (url, init) => {
        assert.equal(url, "/api/projects");
        assert.equal(init?.method, "POST");
        assert.equal(init?.body, '{"title":"test"}');
        return Response.json({ id: "p" });
      },
    },
  );
  assert.deepEqual(payload, { id: "p" });
});
