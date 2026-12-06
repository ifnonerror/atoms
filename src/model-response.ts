export async function readBoundedResponse(
  response: Response,
  maxBytes = 8 * 1024 * 1024,
) {
  if (!response.body) throw Error("模型服务返回空响应");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw Error(`模型响应超过${maxBytes}字节安全边界`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf-8");
  } finally {
    reader.releaseLock();
  }
}
