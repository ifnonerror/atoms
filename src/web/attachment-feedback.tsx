import React from "react";
export function AttachmentFeedback({
  attachments,
  disabled,
  onRetry,
}: {
  attachments: {
    id: string;
    name: string;
    status: string;
    error?: string;
    normalized?: { warnings?: string[] };
  }[];
  disabled: boolean;
  onRetry: (id: string) => void;
}) {
  return (
    <div className="attachment-feedback" aria-live="polite">
      {attachments.map((a) =>
        a.status === "failed" ? (
          <div key={a.id} className="attachment-error">
            <p>
              {a.name}：{a.error || "附件解析失败，请重试"}
            </p>
            <button
              disabled={disabled}
              aria-label={`重试解析 ${a.name}`}
              onClick={() => onRetry(a.id)}
            >
              重试解析
            </button>
          </div>
        ) : a.normalized?.warnings?.length ? (
          <details key={a.id}>
            <summary>{a.name} · 解析说明</summary>
            <ul>
              {a.normalized.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            <button
              disabled={disabled}
              aria-label={`重新解析 ${a.name}`}
              onClick={() => onRetry(a.id)}
            >
              重新解析
            </button>
          </details>
        ) : null,
      )}
    </div>
  );
}
