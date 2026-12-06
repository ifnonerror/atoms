import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  modelCallLimit,
  modelMaxOutput,
  monetaryBudgetEnabled,
} from "../budget-config.js";
import { readBoundedResponse } from "../model-response.js";
import type { reserveAgentCall } from "./budget.js";
import { AGENT_TIMEOUT_MS, MAX_MODEL_RESPONSE_BYTES } from "../limits.js";
/** Loopback credential broker: the runtime receives a disposable token, never platform/provider credentials. */
export async function startDshGateway(options: {
  run: { id: string; claim: string };
  signal: AbortSignal;
  model: string;
  baseURL: string;
  key: string;
  reserve?: typeof reserveAgentCall;
  onRequest?: (ordinal: number) => Promise<void>;
}) {
  const token = randomBytes(32).toString("hex");
  let calls = 0,
    failed = false,
    queue = Promise.resolve();
  const acquire = () => {
    let release!: () => void;
    const previous = queue;
    queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous.then(() => release);
  };
  const server = createServer(async (req, res) => {
    if (
      req.method !== "POST" ||
      req.url !== "/v1/messages" ||
      (req.headers["x-api-key"] !== token &&
        req.headers.authorization !== `Bearer ${token}`)
    ) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(
        '{"error":{"type":"permission_error","message":"Endpoint denied"}}',
      );
      return;
    }
    const release = await acquire();
    const callLimit = modelCallLimit();
    if (
      failed ||
      options.signal.aborted ||
      (callLimit > 0 && calls >= callLimit)
    ) {
      res.writeHead(409);
      res.end('{"error":{"message":"Agent request closed"}}');
      release();
      return;
    }
    const disconnected = new AbortController();
    const signal = AbortSignal.any([options.signal, disconnected.signal]);
    const onClose = () => {
      if (!res.writableFinished)
        disconnected.abort(Error("DSH client disconnected"));
    };
    res.on("close", onClose);
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const c of req) {
        size += c.length;
        if (size > 32 * 1024 * 1024) throw Error("模型请求超过32MB");
        chunks.push(c);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (
        body.model !== options.model ||
        body.max_tokens !== modelMaxOutput() ||
        body.stream !== true
      )
        throw Error("模型调用配置与任务不符");
      signal.throwIfAborted();
      const url =
        options.baseURL.replace(/\/$/, "") +
        (options.baseURL.replace(/\/$/, "").endsWith("/v1")
          ? "/messages"
          : "/v1/messages");
      const headers = {
        "content-type": "application/json",
        "x-api-key": options.key,
        Authorization: `Bearer ${options.key}`,
        "anthropic-version": "2023-06-01",
      };
      let inputTokens = 0;
      if (monetaryBudgetEnabled()) {
        const count = await fetch(url + "/count_tokens", {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: body.model,
            system: body.system,
            messages: body.messages,
            tools: body.tools,
          }),
          signal,
        });
        if (!count.ok) throw Error("模型 token 计数失败，未发起生成");
        inputTokens = JSON.parse(
          await readBoundedResponse(count, 16384),
        ).input_tokens;
      }
      await options.onRequest?.(calls + 1);
      await (options.reserve || (await import("./budget.js")).reserveAgentCall)(
        options.run,
        calls + 1,
        options.model,
        inputTokens,
      );
      calls++;
      const upstream = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
        redirect: "error",
      });
      if (!upstream.ok)
        throw Error(`模型服务返回 HTTP ${upstream.status}；未自动重试`);
      if (!upstream.body) throw Error("模型响应为空");
      res.writeHead(200, { "content-type": "text/event-stream" });
      let bytes = 0;
      for await (const c of upstream.body) {
        bytes += c.length;
        if (bytes > MAX_MODEL_RESPONSE_BYTES)
          throw Error("模型响应超过16MB安全边界");
        if (!res.write(c)) await once(res, "drain", { signal });
      }
      res.end();
    } catch (error) {
      // A client can close after consuming a completed upstream response while
      // the harness decides the turn ended. That is not an uncertain provider
      // outcome and must not poison an explicit structured recovery call.
      const clientDisconnected =
        error instanceof Error && error.message === "DSH client disconnected";
      if (!clientDisconnected) failed = true;
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              type: "api_error",
              message:
                error instanceof Error ? error.message : "Agent gateway failed",
            },
          }),
        );
      } else res.destroy();
    } finally {
      res.off("close", onClose);
      release();
    }
  });
  server.requestTimeout = AGENT_TIMEOUT_MS;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    get calls() {
      return calls;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
