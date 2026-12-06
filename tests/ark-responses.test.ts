import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anthropicEventsFromArkResponses,
  anthropicToArkResponses,
} from "../src/dsh/ark-responses.js";
import {
  usesArkResponses,
  usesOpenAIProtocol,
} from "../src/dsh/openai-compatible.js";

test("converts Anthropic Messages with images, tool calls and results to Ark Responses", () => {
  const request = anthropicToArkResponses({
    model: "deepseek-v4-1-flash-261017",
    max_tokens: 8192,
    stream: true,
    system: [{ type: "text", text: "System rules" }],
    tools: [
      {
        name: "workspace_write",
        description: "Write a file",
        input_schema: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    ],
    tool_choice: { type: "auto" },
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Build it" },
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: "YWJj",
            },
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Writing files" },
          {
            type: "tool_use",
            id: "call_1",
            name: "workspace_write",
            input: { path: "index.html" },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "call_1", content: "ok" },
          { type: "text", text: "Continue" },
        ],
      },
    ],
  });

  assert.equal(request.instructions, "System rules");
  assert.equal(request.max_output_tokens, 8192);
  assert.equal(request.tools[0].type, "function");
  assert.equal(request.tools[0].name, "workspace_write");
  assert.equal(request.tool_choice, "auto");
  assert.deepEqual(request.input[0], {
    role: "user",
    content: [
      { type: "input_text", text: "Build it" },
      {
        type: "input_image",
        image_url: "data:image/png;base64,YWJj",
      },
    ],
  });
  assert.deepEqual(request.input[1], {
    role: "assistant",
    content: [{ type: "output_text", text: "Writing files" }],
  });
  assert.deepEqual(request.input[2], {
    type: "function_call",
    call_id: "call_1",
    name: "workspace_write",
    arguments: '{"path":"index.html"}',
  });
  assert.deepEqual(request.input[3], {
    type: "function_call_output",
    call_id: "call_1",
    output: "ok",
  });
  assert.deepEqual(request.input[4], {
    role: "user",
    content: [{ type: "input_text", text: "Continue" }],
  });
});

test("maps Ark Responses text and tool SSE events to Anthropic events", async () => {
  const events = [
    {
      type: "response.created",
      response: {
        id: "resp_test",
        model: "deepseek-v4-1-flash-261017",
      },
    },
    {
      type: "response.output_item.added",
      item: {
        id: "msg_1",
        type: "message",
        role: "assistant",
      },
    },
    {
      type: "response.output_text.delta",
      item_id: "msg_1",
      delta: "Working",
    },
    {
      type: "response.output_item.done",
      item: {
        id: "msg_1",
        type: "message",
        content: [{ type: "output_text", text: "Working" }],
      },
    },
    {
      type: "response.output_item.added",
      item: {
        id: "fc_1",
        type: "function_call",
        call_id: "call_1",
        name: "workspace_write",
        arguments: "",
      },
    },
    {
      type: "response.function_call_arguments.delta",
      item_id: "fc_1",
      delta: '{"path":',
    },
    {
      type: "response.function_call_arguments.delta",
      item_id: "fc_1",
      delta: '"index.html"}',
    },
    {
      type: "response.output_item.done",
      item: {
        id: "fc_1",
        type: "function_call",
        call_id: "call_1",
        name: "workspace_write",
        arguments: '{"path":"index.html"}',
      },
    },
    {
      type: "response.completed",
      response: {
        id: "resp_test",
        model: "deepseek-v4-1-flash-261017",
        status: "completed",
        usage: { input_tokens: 120, output_tokens: 30 },
      },
    },
  ];
  const payload = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
  const translated: any[] = [];
  for await (const event of anthropicEventsFromArkResponses(stream))
    translated.push(event);

  assert.equal(translated[0].type, "message_start");
  assert.equal(translated[0].message.id, "resp_test");
  assert.deepEqual(
    translated
      .filter((event) => event.type === "content_block_delta")
      .map((event) => event.delta),
    [
      { type: "text_delta", text: "Working" },
      { type: "input_json_delta", partial_json: '{"path":' },
      {
        type: "input_json_delta",
        partial_json: '"index.html"}',
      },
    ],
  );
  assert.deepEqual(
    translated
      .filter((event) => event.type === "content_block_stop")
      .map((event) => event.index),
    [0, 1],
  );
  assert.deepEqual(translated.at(-2), {
    type: "message_delta",
    delta: { stop_reason: "tool_use", stop_sequence: null },
    usage: { output_tokens: 30 },
  });
  assert.deepEqual(translated.at(-1), { type: "message_stop" });
});

test("recognizes Ark Responses without treating it as Chat Completions", () => {
  const baseURL = "https://ark.cn-beijing.volces.com/api/v3";
  assert.equal(usesArkResponses(baseURL, ""), true);
  assert.equal(usesOpenAIProtocol(baseURL, ""), false);
  assert.equal(usesArkResponses(baseURL, "anthropic"), false);
  assert.equal(usesOpenAIProtocol(baseURL, "openai"), true);
});
