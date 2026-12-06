import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExportWarnings } from "../src/web/export-warnings.js";
test("export compatibility warnings remain visible and escaped after a successful download becomes available", () => {
  assert.equal(renderToStaticMarkup(<ExportWarnings />), "");
  const html = renderToStaticMarkup(
    <ExportWarnings
      warnings={["字体可能不同", "<script>not executable</script>"]}
    />,
  );
  assert.match(html, /role="note"/);
  assert.match(html, /字体可能不同/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});
