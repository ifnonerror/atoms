import { z } from "zod";
export type ToolPermission = "artifact:validate";
export interface ToolContext {
  permissions: ReadonlySet<ToolPermission>;
  signal: AbortSignal;
}
interface Tool<I, O> {
  input: z.ZodType<I>;
  permission: ToolPermission;
  sideEffect: "none";
  timeoutMs: number;
  execute: (input: I, context: ToolContext) => Promise<O>;
}
/** In-process deterministic tools only. No dynamic modules, arbitrary paths or MCP servers. */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool<any, any>>();
  register<I, O>(name: string, tool: Tool<I, O>) {
    if (!/^[a-z][a-z0-9.-]{0,63}$/.test(name) || this.tools.has(name))
      throw Error("工具名称无效或重复");
    if (
      !Number.isSafeInteger(tool.timeoutMs) ||
      tool.timeoutMs < 1 ||
      tool.timeoutMs > 30000
    )
      throw Error("工具超时配置无效");
    this.tools.set(name, Object.freeze({ ...tool }));
  }
  describe() {
    return [...this.tools].map(([name, t]) => ({
      name,
      permission: t.permission,
      sideEffect: t.sideEffect,
      timeoutMs: t.timeoutMs,
    }));
  }
  async execute(
    name: string,
    input: unknown,
    context: ToolContext,
  ): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw Error("工具未实现");
    if (!context.permissions.has(tool.permission)) throw Error("工具权限不足");
    context.signal.throwIfAborted();
    const parsed = tool.input.parse(input);
    const controller = new AbortController();
    const abort = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: () => void = () => {};
    // Timeout stops awaiting and signals cancellation. It is not a CPU/process sandbox.
    try {
      const stop = new Promise<never>((_, reject) => {
        onAbort = () => reject(controller.signal.reason ?? Error("工具已中止"));
        controller.signal.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(
          () => controller.abort(Error("工具执行超时")),
          tool.timeoutMs,
        );
        if (controller.signal.aborted) onAbort();
      });
      return await Promise.race([
        stop,
        Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          return tool.execute(parsed, {
            permissions: context.permissions,
            signal: controller.signal,
          });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", onAbort);
      context.signal.removeEventListener("abort", abort);
    }
  }
}
