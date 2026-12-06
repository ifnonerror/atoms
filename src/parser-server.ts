/** Run only on the private parser network, without model/database/object-store credentials. */
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { parseAttachmentLocally } from "./parse-attachment-local.js";
import { NormalizedAttachment } from "./parser-contract.js";
const token = process.env.PARSER_TOKEN;
if (!token || token.length < 32) throw Error("PARSER_TOKEN至少32字符");
for (const name of Object.keys(process.env))
  if (/^(MODEL_|ANTHROPIC_|DATABASE_URL$|S3_)/.test(name) && process.env[name])
    throw Error("解析服务禁止持有模型/数据库/对象存储配置：" + name);
let active = false;
const server = createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  const supplied = Buffer.from(req.headers.authorization || ""),
    expected = Buffer.from("Bearer " + token);
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    res.writeHead(401);
    res.end('{"error":"unauthorized"}');
    return;
  }
  let url: URL;
  try {
    url = new URL(req.url || "/", "http://parser");
  } catch {
    res.writeHead(400);
    res.end("{}");
    return;
  }
  if (req.method !== "POST" || url.pathname !== "/parse") {
    res.writeHead(404);
    res.end("{}");
    return;
  }
  const name = url.searchParams.get("name");
  if (!name || name.length > 255 || /[\\/\x00-\x1f]/.test(name)) {
    res.writeHead(400);
    res.end('{"error":"invalid filename"}');
    return;
  }
  if (active) {
    res.writeHead(429);
    res.end('{"error":"parser busy"}');
    return;
  }
  active = true;
  const bodyDeadline = setTimeout(
    () => req.destroy(Error("body timeout")),
    10000,
  );
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) {
        res.writeHead(413);
        res.end('{"error":"too large"}');
        return;
      }
      chunks.push(chunk);
    }
    clearTimeout(bodyDeadline);
    const normalized = NormalizedAttachment.parse(
      await parseAttachmentLocally(name, Buffer.concat(chunks)),
    );
    const json = JSON.stringify(normalized);
    if (Buffer.byteLength(json) > 16 * 1024 * 1024) throw Error("解析结果超限");
    res.end(json);
  } catch {
    if (!res.headersSent) res.writeHead(422);
    res.end('{"error":"attachment rejected"}');
  } finally {
    clearTimeout(bodyDeadline);
    active = false;
  }
});
server.requestTimeout = 35000;
server.headersTimeout = 5000;
server.maxConnections = 8;
server.timeout = 40000;
server.listen(Number(process.env.PARSER_PORT || 4320), "0.0.0.0");
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
  });
