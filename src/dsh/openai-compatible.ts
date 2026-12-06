type AnthropicBlock = {
  type: string;
  text?: string;
  source?: {
    type?: string;
    media_type?: string;
    data?: string;
  };
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
};

export function usesOpenAIProtocol(
  baseURL: string,
  protocol = process.env.MODEL_PROTOCOL,
) {
  const value = String(protocol || "")
    .trim()
    .toLowerCase();
  if (["openai", "openai-compatible", "chat-completions"].includes(value))
    return true;
  if (["anthropic", "messages"].includes(value)) return false;
  return false;
}

export function usesArkResponses(
  baseURL: string,
  protocol = process.env.MODEL_PROTOCOL,
) {
  const value = String(protocol || "")
    .trim()
    .toLowerCase();
  if (["ark-responses", "responses"].includes(value)) return true;
  if (
    [
      "anthropic",
      "messages",
      "openai",
      "openai-compatible",
      "chat-completions",
    ].includes(value)
  )
    return false;
  try {
    return new URL(baseURL).hostname === "ark.cn-beijing.volces.com";
  } catch {
    return false;
  }
}

function textFromContent(value: unknown) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .filter((block: any) => block?.type === "text")
    .map((block: any) => String(block.text || ""))
    .join("");
}

function convertMessages(body: any) {
  const messages: any[] = [];
  if (body.system)
    messages.push({ role: "system", content: textFromContent(body.system) });
  for (const message of body.messages || []) {
    const blocks: AnthropicBlock[] = Array.isArray(message.content)
      ? message.content
      : [{ type: "text", text: String(message.content || "") }];
    if (message.role === "assistant") {
      const text = blocks
        .filter((block) => block.type === "text")
        .map((block) => String(block.text || ""))
        .join("");
      const toolCalls = blocks
        .filter((block) => block.type === "tool_use")
        .map((block) => ({
          id: String(block.id || ""),
          type: "function",
          function: {
            name: String(block.name || ""),
            arguments: JSON.stringify(block.input || {}),
          },
        }));
      messages.push({
        role: "assistant",
        content: text || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }

    for (const block of blocks.filter((item) => item.type === "tool_result")) {
      messages.push({
        role: "tool",
        tool_call_id: String(block.tool_use_id || ""),
        content: textFromContent(block.content),
      });
    }
    const content: any[] = [];
    for (const block of blocks) {
      if (block.type === "text")
        content.push({ type: "text", text: String(block.text || "") });
      if (
        block.type === "image" &&
        block.source?.type === "base64" &&
        block.source.data
      )
        content.push({
          type: "image_url",
          image_url: {
            url: `data:${block.source.media_type || "image/png"};base64,${block.source.data}`,
          },
        });
    }
    if (content.length)
      messages.push({
        role: "user",
        content:
          content.length === 1 && content[0].type === "text"
            ? content[0].text
            : content,
      });
  }
  return messages;
}

export function anthropicToOpenAI(body: any) {
  const tools = Array.isArray(body.tools)
    ? body.tools.map((tool: any) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description || "",
          parameters: tool.input_schema || { type: "object", properties: {} },
        },
      }))
    : [];
  let toolChoice: any;
  if (body.tool_choice?.type === "any") toolChoice = "required";
  else if (body.tool_choice?.type === "tool")
    toolChoice = {
      type: "function",
      function: { name: body.tool_choice.name },
    };
  else if (body.tool_choice?.type === "auto") toolChoice = "auto";
  return {
    model: body.model,
    messages: convertMessages(body),
    max_tokens: body.max_tokens,
    stream: true,
    stream_options: { include_usage: true },
    ...(tools.length ? { tools, tool_choice: toolChoice } : {}),
    ...(body.temperature === undefined
      ? {}
      : { temperature: body.temperature }),
    ...(body.top_p === undefined ? {} : { top_p: body.top_p }),
  };
}

type OpenAIChunk = {
  id?: string;
  model?: string;
  choices?: {
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: {
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
};

async function* sseData(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      while (buffer.includes("\n\n")) {
        const end = buffer.indexOf("\n\n");
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield data;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function* anthropicEventsFromOpenAI(
  stream: ReadableStream<Uint8Array>,
) {
  let started = false;
  let nextIndex = 0;
  let textIndex: number | null = null;
  const tools = new Map<
    number,
    { blockIndex: number; opened: boolean; arguments: string }
  >();
  let finishReason = "stop";
  let outputTokens = 0;

  const start = (id: string, model: string, inputTokens = 0) => {
    if (started) return;
    started = true;
    return {
      type: "message_start",
      message: {
        id,
        type: "message",
        role: "assistant",
        content: [],
        model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: inputTokens, output_tokens: 0 },
      },
    };
  };

  for await (const data of sseData(stream)) {
    if (data === "[DONE]") continue;
    let chunk: OpenAIChunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      continue;
    }
    if (!started)
      yield start(
        String(chunk.id || "openai-compatible"),
        String(chunk.model || ""),
        Number(chunk.usage?.prompt_tokens || 0),
      )!;
    outputTokens = Number(chunk.usage?.completion_tokens || outputTokens);
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta || {};
    if (delta.content) {
      if (textIndex === null) {
        textIndex = nextIndex++;
        yield {
          type: "content_block_start",
          index: textIndex,
          content_block: { type: "text", text: "" },
        };
      }
      yield {
        type: "content_block_delta",
        index: textIndex,
        delta: { type: "text_delta", text: String(delta.content) },
      };
    }
    for (const call of delta.tool_calls || []) {
      const key = Number(call.index || 0);
      let state = tools.get(key);
      if (!state) {
        state = {
          blockIndex: nextIndex++,
          opened: true,
          arguments: "",
        };
        tools.set(key, state);
        yield {
          type: "content_block_start",
          index: state.blockIndex,
          content_block: {
            type: "tool_use",
            id: String(call.id || `tool-${key}`),
            name: String(call.function?.name || ""),
            input: {},
          },
        };
      }
      const fragment = String(call.function?.arguments || "");
      if (fragment) {
        state.arguments += fragment;
        yield {
          type: "content_block_delta",
          index: state.blockIndex,
          delta: { type: "input_json_delta", partial_json: fragment },
        };
      }
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  if (!started) yield start("openai-compatible", "")!;
  if (textIndex !== null)
    yield { type: "content_block_stop", index: textIndex };
  for (const state of [...tools.values()].sort(
    (a, b) => a.blockIndex - b.blockIndex,
  ))
    yield { type: "content_block_stop", index: state.blockIndex };
  yield {
    type: "message_delta",
    delta: {
      stop_reason:
        finishReason === "tool_calls"
          ? "tool_use"
          : finishReason === "length"
            ? "max_tokens"
            : "end_turn",
      stop_sequence: null,
    },
    usage: { output_tokens: outputTokens },
  };
  yield { type: "message_stop" };
}
