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
import {
  anthropicEventsFromOpenAI,
  anthropicToOpenAI,
  usesOpenAIProtocol,
  usesArkResponses,
} from "./openai-compatible.js";
import {
  anthropicEventsFromArkResponses,
  anthropicToArkResponses,
} from "./ark-responses.js";
/** Loopback credential broker: the runtime receives a disposable token, never platform/provider credentials. */
export async function startDshGateway(options: {
  run: { id: string; claim: string };
  signal: AbortSignal;
  model: string;
  baseURL: string;
  key: string;
  reserve?: typeof reserveAgentCall;
  onRequest?: (ordinal: number) => Promise<void>;
  callLimit?: number;
}) {
  const token = randomBytes(32).toString("hex");
  let calls = 0,
    failed = false,
    lastError: string | null = null,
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
    const configuredLimit = modelCallLimit();
    const callLimit = options.callLimit
      ? configuredLimit > 0
        ? Math.min(options.callLimit, configuredLimit)
        : options.callLimit
      : configuredLimit;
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
      const baseURL = options.baseURL.replace(/\/$/, "");
      const arkResponses = usesArkResponses(baseURL);
      const openAI = !arkResponses && usesOpenAIProtocol(baseURL);
      const url = arkResponses
        ? baseURL +
          (/\/(?:v1|v3)$/.test(baseURL) ? "/responses" : "/v1/responses")
        : openAI
          ? baseURL +
            (/\/(?:v1|v3)$/.test(baseURL)
              ? "/chat/completions"
              : "/v1/chat/completions")
          : baseURL + (baseURL.endsWith("/v1") ? "/messages" : "/v1/messages");
      const headers = {
        "content-type": "application/json",
        ...(arkResponses
          ? { Authorization: `Bearer ${options.key}` }
          : openAI
            ? { Authorization: `Bearer ${options.key}` }
            : {
                Authorization: `Bearer ${options.key}`,
                "x-api-key": options.key,
                "anthropic-version": "2023-06-01",
              }),
      };
      let inputTokens = 0;
      if (monetaryBudgetEnabled()) {
        if (openAI || arkResponses)
          throw Error(
            "当前兼容协议要求 MODEL_BUDGET_MODE=disabled，直到配置兼容的 token 计数",
          );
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
        body: JSON.stringify(
          arkResponses
            ? anthropicToArkResponses(body)
            : openAI
              ? anthropicToOpenAI(body)
              : body,
        ),
        signal,
        redirect: "error",
      });
      if (!upstream.ok)
        throw Error(
          upstream.status === 429
            ? "模型服务额度不足或请求过于频繁（HTTP 429）；请检查供应商免费额度后重试"
            : `模型服务返回 HTTP ${upstream.status}；未自动重试`,
        );
      if (!upstream.body) throw Error("模型响应为空");
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (openAI || arkResponses) {
        const events = arkResponses
          ? anthropicEventsFromArkResponses(upstream.body)
          : anthropicEventsFromOpenAI(upstream.body);
        for await (const event of events) {
          const chunk = Buffer.from(
            `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
          );
          if (chunk.length > MAX_MODEL_RESPONSE_BYTES)
            throw Error("模型响应超过16MB安全边界");
          if (!res.write(chunk)) await once(res, "drain", { signal });
        }
      } else {
        let bytes = 0;
        for await (const c of upstream.body) {
          bytes += c.length;
          if (bytes > MAX_MODEL_RESPONSE_BYTES)
            throw Error("模型响应超过16MB安全边界");
          if (!res.write(c)) await once(res, "drain", { signal });
        }
      }
      res.end();
    } catch (error) {
      // A client can close after consuming a completed upstream response while
      // the harness decides the turn ended. That is not an uncertain provider
      // outcome and must not poison an explicit structured recovery call.
      const clientDisconnected =
        error instanceof Error && error.message === "DSH client disconnected";
      if (!clientDisconnected) {
        failed = true;
        lastError =
          error instanceof Error ? error.message : "Agent gateway failed";
      }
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
    get lastError() {
      return lastError;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
