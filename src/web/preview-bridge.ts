/** Host-side capability bridge. The caller pins request handling to one project. */
import { MAX_PREVIEW_MESSAGE_BYTES } from "../limits.js";

export interface PreviewPort {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(value: unknown): void;
  close(): void;
}
type DataRequest = {
  type: "data";
  id: number;
  method: "get" | "set" | "remove";
  key: string;
  value?: unknown;
};
export function attachPreviewBridge(
  port: PreviewPort,
  request: (data: DataRequest) => Promise<{ value?: unknown }>,
  onError: (message: string) => void,
  now: () => number = Date.now,
) {
  let closed = false,
    count = 0,
    windowStart = now(),
    errors = 0;
  const pending = new Set<number>();
  const send = (value: unknown) => {
    if (!closed) port.postMessage(value);
  };
  port.onmessage = ({ data }) => {
    if (closed || !data || typeof data !== "object") return;
    const d = data as Record<string, unknown>;
    if (now() - windowStart >= 60000) {
      count = 0;
      errors = 0;
      windowStart = now();
    }
    if (d.type === "runtime-error") {
      if (++errors <= 10) onError(String(d.message).slice(0, 2000));
      return;
    }
    if (d.type !== "data") return;
    // Unreplyable or duplicate IDs are ignored, never allowed to settle another call.
    if (
      !Number.isSafeInteger(d.id) ||
      (d.id as number) < 1 ||
      pending.has(d.id as number)
    )
      return;
    const id = d.id as number;
    try {
      if (
        ++count > 120 ||
        pending.size >= 8 ||
        !["get", "set", "remove"].includes(String(d.method)) ||
        typeof d.key !== "string" ||
        !/^[\w.:-]{1,80}$/.test(d.key) ||
        new TextEncoder().encode(JSON.stringify(d)).byteLength >
          MAX_PREVIEW_MESSAGE_BYTES
      )
        throw Error("数据请求不符合协议或超过限额");
    } catch {
      send({ type: "result", id, error: "数据请求不符合协议或超过限额" });
      return;
    }
    pending.add(id);
    void (async () => {
      try {
        const result = await request(d as DataRequest);
        send({ type: "result", id, value: result.value ?? null });
      } catch (e) {
        // Generated code may catch/ignore a rejected promise. Keep a truthful host-side warning.
        // The shared reporting budget bounds hostile spam; disposal fences late-version errors.
        if (!closed && ++errors <= 10)
          onError(
            d.method === "get"
              ? "预览数据读取失败，请勿将当前空白结果视为没有数据；请检查连接后重试。"
              : "预览数据保存失败，请勿将当前改动视为已保存；请检查连接后重试。",
          );
        send({
          type: "result",
          id,
          error: e instanceof Error ? e.message : "数据操作失败",
        });
      } finally {
        pending.delete(id);
      }
    })();
  };
  return () => {
    closed = true;
    port.onmessage = null;
    pending.clear();
    port.close();
  };
}
