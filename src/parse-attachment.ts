import { imageSize } from "image-size";
import { createHash } from "node:crypto";
import { NormalizedAttachment, parserEndpoint } from "./parser-contract.js";
import type { Normalized } from "./attachments.js";
import { parseAttachmentLocally } from "./parse-attachment-local.js";
export async function parseAttachment(
  name: string,
  bytes: Buffer,
): Promise<Normalized> {
  const endpoint = parserEndpoint();
  if (!endpoint) return parseAttachmentLocally(name, bytes);
  if (!bytes.length || bytes.length > 10 * 1024 * 1024)
    throw Error("附件必须非空且不超过10MB");
  const response = await fetch(
    endpoint + "/parse?name=" + encodeURIComponent(name),
    {
      method: "POST",
      headers: {
        authorization: "Bearer " + process.env.PARSER_TOKEN,
        "content-type": "application/octet-stream",
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(35000),
      redirect: "error",
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("隔离解析服务拒绝附件或暂时不可用（" + response.status + "）");
  }
  if (!response.body) throw Error("解析服务无响应内容");
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16 * 1024 * 1024) throw Error("解析响应超限");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const parsed = NormalizedAttachment.parse(
    JSON.parse(Buffer.concat(chunks).toString("utf8")),
  );
  if (parsed.contentHash !== createHash("sha256").update(bytes).digest("hex"))
    throw Error("解析结果与附件哈希不符");
  let imageBytes = 0;
  for (const image of parsed.images || []) {
    const b = Buffer.from(image.base64, "base64");
    imageBytes += b.length;
    if (
      !b.length ||
      b.toString("base64") !== image.base64 ||
      !b
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      imageBytes > 8 * 1024 * 1024 ||
      image.contentHash !== createHash("sha256").update(b).digest("hex")
    )
      throw Error("解析图片内容或大小无效");
    const dimensions = imageSize(new Uint8Array(b));
    if (
      dimensions.width !== image.width ||
      dimensions.height !== image.height ||
      image.width * image.height > 24000000
    )
      throw Error("解析图片尺寸不符");
  }
  for (const part of parsed.parts) {
    if (
      part.type === "image" &&
      (part.imageIndex === undefined || !parsed.images?.[part.imageIndex])
    )
      throw Error("解析图片引用无效");
  }
  return parsed;
}
