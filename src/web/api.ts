/** Bounded UI requests. A timeout is not proof that a mutation was rejected. */
export async function requestApi(
  url: string,
  method = "GET",
  data?: unknown,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 20_000,
  );
  try {
    const response = await (options.fetch ?? fetch)("/api" + url, {
      method,
      headers: method === "GET" ? {} : { "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: controller.signal,
    });
    let body: any;
    try {
      body = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw Error("服务响应暂时无法读取，请刷新确认当前状态后再操作。");
    }
    if (!response.ok)
      throw Error(
        typeof body?.error === "string" ? body.error : "请求失败，请稍后重试。",
      );
    return body;
  } catch (error) {
    if (controller.signal.aborted)
      throw Error(
        method === "GET"
          ? "连接超时，尚未确认最新状态，请重新连接。"
          : "连接超时，操作可能已经提交。请刷新确认当前状态后再决定是否重试。",
      );
    if (error instanceof TypeError)
      throw Error(
        method === "GET"
          ? "暂时无法连接服务，请检查网络后重试。"
          : "连接中断，操作结果尚未确认。请刷新确认当前状态后再决定是否重试。",
      );
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
