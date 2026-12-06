import {
  budgetConfig,
  modelCallLimit,
  monetaryBudgetEnabled,
  modelMaxOutput,
} from "./budget-config.js";
import { reserveModelBudget, claimUnmeteredDispatch } from "./budget.js";
import { modelRequestError } from "./model-errors.js";
import { parseModelJson, type ArtifactData } from "./schema.js";
import { AGENT_TIMEOUT_MS } from "./limits.js";
export { buildModelContext } from "./model-context.js";
export function providerReady() {
  try {
    modelCallLimit();
    modelMaxOutput();
    if (monetaryBudgetEnabled()) budgetConfig();
    return (
      Boolean(process.env.MODEL_API_KEY) && Boolean(process.env.MODEL_NAME)
    );
  } catch {
    return false;
  }
}
export { readBoundedResponse } from "./model-response.js";
import { readBoundedResponse } from "./model-response.js";
/** Compatibility orchestration entry; the worker uses the same typed lifecycle explicitly. */
export async function generate(
  project: any,
  input: any,
  base: ArtifactData | null,
  signal: AbortSignal,
  run: { id: string; claim: string },
) {
  const { getArtifactHandler } = await import("./handlers.js");
  const handler = getArtifactHandler(project.kind);
  return handler.generate(
    await handler.prepare(project, input, base, signal),
    signal,
    run,
  );
}
/** Provider transport only. Artifact-specific preparation and output policy belong to handlers. */
export async function requestArtifact(
  system: string,
  messages: unknown[],
  signal: AbortSignal,
  run: { id: string; claim: string },
) {
  if (!process.env.MODEL_API_KEY || !process.env.MODEL_NAME)
    throw Error(
      "模型尚未配置：需要 MODEL_NAME 和有效的 MODEL_API_KEY。不会使用模拟结果替代真实生成。",
    );
  if (monetaryBudgetEnabled()) budgetConfig();
  signal.throwIfAborted();
  const baseUrl = (
    process.env.MODEL_BASE_URL || "https://api.anthropic.com"
  ).replace(/\/$/, "");
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) controller.abort();
  const timeout = setTimeout(abort, AGENT_TIMEOUT_MS);
  try {
    const key = process.env.MODEL_API_KEY!;
    const headers = {
      "content-type": "application/json",
      "x-api-key": key,
      Authorization: `Bearer ${key}`,
      "anthropic-version": "2023-06-01",
    };
    const request = {
      model: process.env.MODEL_NAME!,
      max_tokens: modelMaxOutput(),
      ...(new URL(baseUrl).hostname === "api.deepseek.com"
        ? { thinking: { type: "disabled" } }
        : {}),
      system,
      messages,
    };
    const messagesUrl =
      baseUrl + (baseUrl.endsWith("/v1") ? "/messages" : "/v1/messages");
    if (monetaryBudgetEnabled()) {
      const counted = await fetch(messagesUrl + "/count_tokens", {
        method: "POST",
        headers,
        body: JSON.stringify({ model: request.model, system, messages }),
        signal: controller.signal,
      });
      if (!counted.ok)
        throw Error(
          "模型 token 计数不可用，未发起生成；HTTP " + counted.status,
        );
      const count = JSON.parse(await readBoundedResponse(counted, 16384));
      await reserveModelBudget(run, count.input_tokens, request.model);
    } else {
      await claimUnmeteredDispatch(run, request.model);
    }
    controller.signal.throwIfAborted();
    const r = await fetch(messagesUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
      signal: controller.signal,
    });
    if (!r.ok)
      throw Error(`模型服务返回 HTTP ${r.status}，请检查权限、额度与配置`);
    const responseText = await readBoundedResponse(r);
    let out: any;
    try {
      out = JSON.parse(responseText);
    } catch {
      throw Error(
        "模型服务响应格式异常，未保存新版本；已有版本不受影响。请检查服务状态后手动重试。",
      );
    }
    if (out.stop_reason === "max_tokens")
      throw Error("模型输出达到长度上限，未保存不完整版本，请缩小需求后重试");
    if (!Array.isArray(out.content))
      throw Error("模型服务返回不兼容的响应格式");
    const artifact = parseModelJson(
      out.content
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join(""),
    );
    return { artifact, usage: out.usage };
  } catch (error) {
    throw modelRequestError(
      error,
      signal.aborted,
      controller.signal.aborted && !signal.aborted,
    );
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}
