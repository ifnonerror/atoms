import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AttachmentFeedback } from "../src/web/attachment-feedback.js";

test("attachment errors expose actionable retry and retain safe accessible text", () => {
  const html = renderToStaticMarkup(
    <AttachmentFeedback
      attachments={[
        {
          id: "a",
          name: "<test>.pptx",
          status: "failed",
          error: "图片预算超限",
        },
      ]}
      disabled={false}
      onRetry={() => {}}
    />,
  );
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /图片预算超限/);
  assert.match(html, /aria-label="重试解析 &lt;test&gt;.pptx"/);
  assert.doesNotMatch(html, /<test>/);
  assert.doesNotMatch(html, /disabled=""/);
});
test("retry is disabled while busy and successful parse warnings remain inspectable", () => {
  const html = renderToStaticMarkup(
    <AttachmentFeedback
      attachments={[
        { id: "a", name: "failed.pptx", status: "failed" },
        {
          id: "b",
          name: "ready.pptx",
          status: "ready",
          normalized: { warnings: ["参考图已缩小", "跳过额外图片"] },
        },
      ]}
      disabled={true}
      onRetry={() => {}}
    />,
  );
  assert.match(html, /disabled=""/);
  assert.match(html, /<details>/);
  assert.match(html, /<summary>ready.pptx/);
  assert.match(html, /参考图已缩小/);
  assert.match(html, /跳过额外图片/);
  assert.match(html, /重新解析/);
});
