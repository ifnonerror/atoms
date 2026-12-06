type AnthropicBlock = {
  type: string;
  text?: string;
  source?: {
    type?: string;
    media_type?: string;
    data?: string;
    url?: string;
  };
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
};

function textFromContent(value: unknown) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .filter((block: any) => block?.type === "text")
    .map((block: any) => String(block.text || ""))
    .join("");
}

function imageContent(block: AnthropicBlock) {
  if (block.source?.type === "base64" && block.source.data) {
    return {
      type: "input_image",
      image_url: `data:${block.source.media_type || "image/png"};base64,${block.source.data}`,
    };
  }
  if (block.source?.type === "url" && block.source.url) {
    return { type: "input_image", image_url: block.source.url };
  }
  return null;
}

function appendInputMessage(
  input: unknown[],
  role: "user" | "assistant",
  content: unknown[],
) {
  if (!content.length) return;
  input.push({ role, content });
}

function convertMessages(body: any) {
  const input: unknown[] = [];
  for (const message of body.messages || []) {
    const blocks: AnthropicBlock[] = Array.isArray(message.content)
      ? message.content
      : [{ type: "text", text: String(message.content || "") }];
    let content: unknown[] = [];
    const flush = () =>
      appendInputMessage(
        input,
        message.role === "assistant" ? "assistant" : "user",
        content,
      );

    for (const block of blocks) {
      if (message.role === "assistant" && block.type === "tool_use") {
        flush();
        content = [];
        input.push({
          type: "function_call",
          call_id: String(block.id || ""),
          name: String(block.name || ""),
          arguments: JSON.stringify(block.input || {}),
        });
        continue;
      }
      if (message.role !== "assistant" && block.type === "tool_result") {
        flush();
        content = [];
        input.push({
          type: "function_call_output",
          call_id: String(block.tool_use_id || ""),
          output: textFromContent(block.content),
        });
        continue;
      }
      if (block.type === "text") {
        content.push({
          type: message.role === "assistant" ? "output_text" : "input_text",
          text: String(block.text || ""),
        });
        continue;
      }
      if (block.type === "image" && message.role !== "assistant") {
        const image = imageContent(block);
        if (image) content.push(image);
      }
    }
    flush();
  }
  return input;
}

export function anthropicToArkResponses(body: any) {
  const tools = Array.isArray(body.tools)
    ? body.tools.map((tool: any) => ({
        type: "function",
        name: String(tool.name || ""),
        description: String(tool.description || ""),
        parameters: tool.input_schema || { type: "object", properties: {} },
      }))
    : [];
  let toolChoice: any;
  if (body.tool_choice?.type === "any") toolChoice = "required";
  else if (body.tool_choice?.type === "tool")
    toolChoice = {
      type: "function",
      name: String(body.tool_choice.name || ""),
    };
  else if (body.tool_choice?.type === "auto") toolChoice = "auto";

  return {
    model: body.model,
    instructions: textFromContent(body.system),
    input: convertMessages(body),
    max_output_tokens: body.max_tokens,
    stream: true,
    ...(tools.length ? { tools, tool_choice: toolChoice } : {}),
    ...(body.temperature === undefined
      ? {}
      : { temperature: body.temperature }),
    ...(body.top_p === undefined ? {} : { top_p: body.top_p }),
  };
}

type ResponsesEvent = {
  type?: string;
  delta?: string;
  item_id?: string;
  item?: {
    id?: string;
    call_id?: string;
    type?: string;
    name?: string;
    arguments?: string;
    content?: { type?: string; text?: string }[];
  };
  response?: {
    id?: string;
    model?: string;
    status?: string;
    incomplete_details?: { reason?: string };
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
    };
  };
  error?: { message?: string; code?: string };
};

type BlockState = {
  index: number;
  type: "text" | "tool";
  id: string;
  name: string;
  text: string;
  arguments: string;
  closed: boolean;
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

export async function* anthropicEventsFromArkResponses(
  stream: ReadableStream<Uint8Array>,
) {
  let started = false;
  let nextIndex = 0;
  let completed = false;
  let responseId = "ark-responses";
  let model = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let incompleteReason = "";
  const blocks = new Map<string, BlockState>();

  const start = () => {
    if (started) return null;
    started = true;
    return {
      type: "message_start",
      message: {
        id: responseId,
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

  const ensureBlock = (
    key: string,
    type: "text" | "tool",
    id = "",
    name = "",
  ): BlockState => {
    const existing = blocks.get(key);
    if (existing) return existing;
    const state: BlockState = {
      index: nextIndex++,
      type,
      id,
      name,
      text: "",
      arguments: "",
      closed: false,
    };
    blocks.set(key, state);
    return state;
  };

  const blockStart = (state: BlockState) =>
    state.type === "text"
      ? {
          type: "content_block_start",
          index: state.index,
          content_block: { type: "text", text: "" },
        }
      : {
          type: "content_block_start",
          index: state.index,
          content_block: {
            type: "tool_use",
            id: state.id || `tool-${state.index}`,
            name: state.name,
            input: {},
          },
        };

  const closeBlock = (state: BlockState) => {
    if (state.closed) return null;
    state.closed = true;
    return { type: "content_block_stop", index: state.index };
  };

  for await (const data of sseData(stream)) {
    if (data === "[DONE]") continue;
    let event: ResponsesEvent;
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }
    if (event.type === "error" || event.type === "response.failed") {
      const message =
        event.error?.message ||
        (event.response as any)?.error?.message ||
        "火山引擎响应失败";
      throw Error(String(message));
    }
    if (event.response?.id) responseId = event.response.id;
    if (event.response?.model) model = event.response.model;
    if (event.response?.usage?.input_tokens !== undefined)
      inputTokens = Number(event.response.usage.input_tokens);
    if (event.response?.usage?.output_tokens !== undefined)
      outputTokens = Number(event.response.usage.output_tokens);
    if (event.response?.incomplete_details?.reason)
      incompleteReason = event.response.incomplete_details.reason;

    if (
      event.type === "response.created" ||
      event.type === "response.in_progress" ||
      event.type === "response.content_part.added" ||
      event.type === "response.output_text.done" ||
      event.type === "response.content_part.done"
    ) {
      const initial = start();
      if (initial) yield initial;
      continue;
    }

    if (event.type === "response.output_item.added" && event.item) {
      const initial = start();
      if (initial) yield initial;
      if (event.item.type === "message") {
        const key = String(event.item.id || "message");
        const state = ensureBlock(key, "text");
        yield blockStart(state);
      } else if (event.item.type === "function_call") {
        const key = String(event.item.id || event.item.call_id || "tool");
        const state = ensureBlock(
          key,
          "tool",
          String(event.item.call_id || event.item.id || ""),
          String(event.item.name || ""),
        );
        yield blockStart(state);
      }
      continue;
    }

    if (event.type === "response.output_text.delta" && event.delta) {
      const initial = start();
      if (initial) yield initial;
      const key = String(event.item_id || "message");
      const state = ensureBlock(key, "text");
      if (!state.closed) {
        state.text += event.delta;
        yield {
          type: "content_block_delta",
          index: state.index,
          delta: { type: "text_delta", text: event.delta },
        };
      }
      continue;
    }

    if (
      event.type === "response.function_call_arguments.delta" &&
      event.delta
    ) {
      const initial = start();
      if (initial) yield initial;
      const key = String(event.item_id || "tool");
      const state = ensureBlock(key, "tool");
      if (!state.closed) {
        state.arguments += event.delta;
        yield {
          type: "content_block_delta",
          index: state.index,
          delta: {
            type: "input_json_delta",
            partial_json: event.delta,
          },
        };
      }
      continue;
    }

    if (event.type === "response.output_item.done" && event.item) {
      const initial = start();
      if (initial) yield initial;
      if (event.item.type === "message") {
        const key = String(event.item.id || "message");
        const state = ensureBlock(key, "text");
        const fullText = (event.item.content || [])
          .filter((part) => part.type === "output_text")
          .map((part) => String(part.text || ""))
          .join("");
        if (!state.text && fullText) {
          state.text = fullText;
          yield {
            type: "content_block_delta",
            index: state.index,
            delta: { type: "text_delta", text: fullText },
          };
        }
        const stop = closeBlock(state);
        if (stop) yield stop;
      } else if (event.item.type === "function_call") {
        const key = String(event.item.id || event.item.call_id || "tool");
        const state = ensureBlock(
          key,
          "tool",
          String(event.item.call_id || event.item.id || ""),
          String(event.item.name || ""),
        );
        const fullArguments = String(event.item.arguments || "");
        if (!state.arguments && fullArguments) {
          state.arguments = fullArguments;
          yield {
            type: "content_block_delta",
            index: state.index,
            delta: {
              type: "input_json_delta",
              partial_json: fullArguments,
            },
          };
        }
        const stop = closeBlock(state);
        if (stop) yield stop;
      }
      continue;
    }

    if (event.type === "response.completed") {
      completed = true;
      const initial = start();
      if (initial) yield initial;
      break;
    }
  }

  const initial = start();
  if (initial) yield initial;
  for (const state of [...blocks.values()].sort((a, b) => a.index - b.index)) {
    const stop = closeBlock(state);
    if (stop) yield stop;
  }
  const hasToolUse = [...blocks.values()].some(
    (state) => state.type === "tool",
  );
  yield {
    type: "message_delta",
    delta: {
      stop_reason:
        incompleteReason === "max_output_tokens"
          ? "max_tokens"
          : hasToolUse
            ? "tool_use"
            : "end_turn",
      stop_sequence: null,
    },
    usage: { output_tokens: outputTokens },
  };
  yield { type: "message_stop" };
  if (!completed && outputTokens === 0 && blocks.size === 0)
    throw Error("火山引擎响应流意外结束，未收到有效完成事件");
}
