/** Do not expose network internals or automatically replay a possibly billed dispatch. */
export function modelRequestError(
  error: unknown,
  interrupted: boolean,
  timedOut: boolean,
): unknown {
  if (interrupted)
    return new Error(
      "模型请求已中断，未保存新版本；已有版本不受影响。是否产生费用请以供应商账单为准。",
    );
  if (timedOut)
    return new Error(
      "模型请求超时，未保存新版本；已有版本不受影响。请求可能已被供应商处理，请检查后手动重试。",
    );
  if (
    error instanceof TypeError &&
    /fetch failed|failed to fetch|networkerror/i.test(error.message)
  )
    return new Error(
      "模型服务连接失败，未保存新版本；已有版本不受影响。请求可能已被供应商处理，请检查网络后手动重试。",
    );
  return error;
}
