import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WebPreview } from "../src/web/web-preview.js";

test("web preview exposes actual stop/reload controls without increasing iframe privileges", () => {
  const markup = renderToStaticMarkup(
    <WebPreview
      pid="fixture-project"
      version="fixture-version"
      artifact={{
        kind: "web_app",
        schemaVersion: 1,
        title: "Non-AI fixture",
        html: "<main>fixture</main>",
        css: "",
        js: "",
      }}
      onError={() => {}}
    />,
  );
  assert.match(markup, /停止预览/);
  assert.match(markup, /重载/);
  assert.match(markup, /sandbox="allow-scripts allow-forms"/);
  assert.ok(!markup.includes("allow-same-origin"));
  assert.equal((markup.match(/<iframe/g) || []).length, 1);
  assert.match(markup, /title="生成应用隔离预览"/);
});
