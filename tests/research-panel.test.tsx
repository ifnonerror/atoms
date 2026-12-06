import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ResearchModeSwitch,
  ResearchPanel,
} from "../src/web/research-panel.js";

test("workflow mode exposes create and research as separate modes", () => {
  const research = renderToStaticMarkup(
    <ResearchModeSwitch mode="deep_research" onChange={() => {}} />,
  );
  assert.match(research, /快速创作/);
  assert.match(research, /深度研究/);
  assert.match(research, /aria-pressed="false"/);
  assert.match(research, /aria-pressed="true"/);
  const create = renderToStaticMarkup(
    <ResearchModeSwitch mode="create" disabled onChange={() => {}} />,
  );
  assert.match(create, /disabled=""/);
});

test("research panel renders numbered evidence and never activates unsafe URLs", () => {
  const html = renderToStaticMarkup(
    <ResearchPanel
      research={{
        question: "研究 <优化器>",
        status: "complete",
        queries: ["optimizer evidence"],
        stats: {
          queries: 1,
          fetchedSources: 1,
          evidenceItems: 1,
        },
        warnings: [],
        sources: [
          {
            id: "S1",
            title: "Measured <result>",
            url: "https://example.com/paper",
            domain: "example.com",
            publishedAt: null,
            fetched: true,
            evidence: ["Validation loss fell by twelve percent."],
          },
          {
            id: "S2",
            title: "Unsafe target",
            url: "javascript:alert(1)",
            domain: "invalid",
            publishedAt: null,
            fetched: false,
            evidence: ["A search summary."],
          },
        ],
      }}
    />,
  );
  assert.match(html, /\[S1\]/);
  assert.match(html, /十二|twelve percent/);
  assert.match(html, /href="https:\/\/example.com\/paper"/);
  assert.ok(!html.includes("javascript:alert"));
  assert.ok(!html.includes("<result>"));
});
