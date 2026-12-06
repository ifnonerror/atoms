import React, { useEffect, useRef, useState } from "react";
import type { ArtifactData } from "../schema.js";
import { attachPreviewBridge } from "./preview-bridge.js";

type Props = {
  artifact: ArtifactData;
  pid: string;
  version: string;
  onError: (message: string) => void;
};
/** Unmounting stops the iframe and closes its capability port; already-dispatched writes may finish. */
export function WebPreview({ artifact, pid, version, onError }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [epoch, setEpoch] = useState(0);
  const [stopped, setStopped] = useState(false);
  const nonce = useRef(crypto.randomUUID());
  const disposeBridge = useRef<(() => void) | null>(null);
  const closeBridge = () => {
    disposeBridge.current?.();
    disposeBridge.current = null;
  };
  useEffect(() => closeBridge, [version, epoch, pid]);
  const init = () => {
    const iframe = ref.current;
    if (!iframe?.contentWindow || stopped) return;
    closeBridge();
    const channel = new MessageChannel();
    disposeBridge.current = attachPreviewBridge(
      channel.port1,
      async (d) => {
        const response = await fetch(
          "/api/projects/" + pid + "/data/" + encodeURIComponent(d.key),
          {
            method:
              d.method === "get"
                ? "GET"
                : d.method === "set"
                  ? "PUT"
                  : "DELETE",
            headers: { "Content-Type": "application/json" },
            body:
              d.method === "set"
                ? JSON.stringify({ value: d.value })
                : d.method === "remove"
                  ? "{}"
                  : undefined,
          },
        );
        const result = await response.json();
        if (!response.ok) throw Error(result.error || "数据操作失败");
        return result;
      },
      onError,
    );
    iframe.contentWindow.postMessage(
      { type: "init", nonce: nonce.current, artifact },
      "*",
      [channel.port2],
    );
  };
  const reload = () => {
    closeBridge();
    onError("");
    nonce.current = crypto.randomUUID();
    setEpoch((value) => value + 1);
    setStopped(false);
  };
  const stop = () => {
    closeBridge();
    setStopped(true);
    onError("");
  };
  return (
    <>
      <div className="preview-address">
        <span className="dot" /> isolated preview{" "}
        <span>· {version.slice(0, 8)}</span>
        <div className="preview-actions">
          {!stopped && <button onClick={stop}>■ 停止预览</button>}
          <button onClick={reload}>{stopped ? "▶ 重新运行" : "↻ 重载"}</button>
        </div>
      </div>
      {stopped ? (
        <section className="preview-stopped" role="status">
          <h3>预览已停止</h3>
          <p>
            生成页面已卸载，数据通道已关闭。代码版本和已保存的数据不会删除。
          </p>
          <p>停止前已经发出的保存请求仍可能完成。重新运行会加载当前版本。</p>
          <button onClick={reload}>▶ 重新运行预览</button>
        </section>
      ) : (
        <iframe
          key={version + "-" + epoch}
          ref={ref}
          title="生成应用隔离预览"
          sandbox="allow-scripts allow-forms"
          src={
            ((artifact as any).sandboxPreviewUrl ||
              (import.meta.env?.VITE_PREVIEW_ORIGIN ||
                (typeof location === "undefined"
                  ? "http://localhost:4312"
                  : `${location.protocol}//${location.hostname}:4312`)) +
                "/shell") +
            "#" +
            nonce.current
          }
          onLoad={init}
        />
      )}
    </>
  );
}
