import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { modelMaxOutput } from "../budget-config.js";
import { MAX_MODEL_RESPONSE_BYTES } from "../limits.js";
import { readBoundedResponse } from "../model-response.js";
import { parseModelJson, WebArtifact } from "../schema.js";

type FetchLike = typeof fetch;

function htmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function completeHtml(title: string, body: string, css: string, js: string) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${htmlEscape(title)}</title>
    <link rel="stylesheet" href="styles.css">
  </head>
  <body>
${body}
    <script src="app.js"></script>
  </body>
</html>
`;
}

export function parseAnthropicSse(value: string) {
  let text = "";
  for (const event of value.split(/\n\n+/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    let item: any;
    try {
      item = JSON.parse(data);
    } catch {
      continue;
    }
    if (
      item.type === "content_block_delta" &&
      item.delta?.type === "text_delta"
    )
      text += String(item.delta.text || "");
    else if (
      item.type === "content_block_start" &&
      item.content_block?.type === "text"
    )
      text += String(item.content_block.text || "");
  }
  return text;
}

export async function generateStructuredWebFallback(options: {
  directory: string;
  gateway: { url: string; token: string };
  model: string;
  system: string;
  messages: unknown[];
  signal: AbortSignal;
  fetchImpl?: FetchLike;
}) {
  const response = await (options.fetchImpl || fetch)(
    options.gateway.url + "/v1/messages",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": options.gateway.token,
        authorization: `Bearer ${options.gateway.token}`,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: options.model,
        max_tokens: modelMaxOutput(),
        stream: true,
        ...(new URL(process.env.MODEL_BASE_URL || "https://api.anthropic.com")
          .hostname === "api.deepseek.com"
          ? { thinking: { type: "disabled" } }
          : {}),
        system: options.system,
        messages: options.messages,
      }),
      signal: options.signal,
    },
  );
  if (!response.ok)
    throw Error(`结构化恢复模型调用失败：HTTP ${response.status}`);
  const text = parseAnthropicSse(
    await readBoundedResponse(response, MAX_MODEL_RESPONSE_BYTES),
  );
  if (!text.trim()) throw Error("结构化恢复模型返回了空内容");
  const artifact = WebArtifact.parse(parseModelJson(text));
  const project = path.join(options.directory, "project");
  const dist = path.join(project, "dist");
  const html = completeHtml(
    artifact.title,
    artifact.html,
    artifact.css,
    artifact.js,
  );
  await Promise.all([
    mkdir(project, { recursive: true }),
    mkdir(dist, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(path.join(project, "index.html"), html, "utf8"),
    writeFile(path.join(project, "styles.css"), artifact.css, "utf8"),
    writeFile(path.join(project, "app.js"), artifact.js, "utf8"),
    writeFile(path.join(dist, "index.html"), html, "utf8"),
    writeFile(path.join(dist, "styles.css"), artifact.css, "utf8"),
    writeFile(path.join(dist, "app.js"), artifact.js, "utf8"),
  ]);
  return {
    created: true as const,
    artifact,
    entry: "dist/index.html",
  };
}
