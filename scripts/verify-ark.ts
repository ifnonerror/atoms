/** Opt-in one-call Ark Responses acceptance. Never imported by the application. */
import assert from "node:assert/strict";
import { startDshGateway } from "../src/dsh/gateway.js";

if (process.env.ARK_VERIFY_CONFIRM !== "1-call")
  throw Error("Set ARK_VERIFY_CONFIRM=1-call to permit one real model request");

const key = process.env.MODEL_API_KEY;
const model = process.env.MODEL_NAME || "deepseek-v4-1-flash-261017";
const baseURL =
  process.env.MODEL_BASE_URL || "https://ark.cn-beijing.volces.com/api/v3";
if (!key) throw Error("MODEL_API_KEY is required");

const maxTokens = Number(process.env.ARK_VERIFY_MAX_TOKENS || 2048);
assert.ok(
  Number.isSafeInteger(maxTokens) && maxTokens > 0,
  "ARK_VERIFY_MAX_TOKENS must be a positive integer",
);

const abort = new AbortController();
const gateway = await startDshGateway({
  run: { id: "ark-provider-smoke", claim: "ark-provider-smoke" },
  signal: abort.signal,
  model,
  key,
  baseURL,
  reserve: async () => {},
});
try {
  const response = await fetch(gateway.url + "/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": gateway.token,
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      stream: true,
      system:
        "You are a protocol smoke test. Call the provided tool exactly once and do not answer with prose.",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Call echo with the exact text ARK_TOOL_OK.",
            },
          ],
        },
      ],
      tools: [
        {
          name: "echo",
          description: "Return a text value.",
          input_schema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
        },
      ],
      tool_choice: { type: "any" },
    }),
  });
  const body = await response.text();
  if (!response.ok)
    throw Error(
      `Ark gateway returned HTTP ${response.status}: ${body.slice(0, 800)}`,
    );
  const events = body
    .split(/\n\n+/)
    .flatMap((chunk) =>
      chunk
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart()),
    )
    .filter((data) => data && data !== "[DONE]")
    .map((data) => JSON.parse(data));
  const toolStart = events.find(
    (event) =>
      event.type === "content_block_start" &&
      event.content_block?.type === "tool_use",
  );
  assert.ok(
    toolStart,
    "Ark stream did not produce an Anthropic tool_use block",
  );
  const partialJson = events
    .filter(
      (event) =>
        event.type === "content_block_delta" &&
        event.index === toolStart.index &&
        event.delta?.type === "input_json_delta",
    )
    .map((event) => event.delta.partial_json)
    .join("");
  const toolInput = JSON.parse(partialJson);
  assert.equal(toolStart.content_block.name, "echo");
  assert.equal(toolInput.text, "ARK_TOOL_OK");
  console.log(
    JSON.stringify(
      {
        ok: true,
        endpoint: baseURL.replace(/\/$/, "") + "/responses",
        model,
        maxTokens,
        tool: toolStart.content_block.name,
        toolInput,
        eventCount: events.length,
      },
      null,
      2,
    ),
  );
} finally {
  await gateway.close();
}
