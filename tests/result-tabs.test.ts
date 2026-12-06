import { test } from "node:test";
import assert from "node:assert/strict";
import { nextResultTab } from "../src/web/result-tabs.js";
test("result tab keyboard navigation wraps and supports Home/End without intercepting unrelated keys", () => {
  assert.equal(nextResultTab("preview", "ArrowRight"), "research");
  assert.equal(nextResultTab("research", "ArrowRight"), "code");
  assert.equal(nextResultTab("checks", "ArrowRight"), "preview");
  assert.equal(nextResultTab("preview", "ArrowLeft"), "checks");
  assert.equal(nextResultTab("code", "Home"), "preview");
  assert.equal(nextResultTab("preview", "End"), "checks");
  assert.equal(nextResultTab("checks", "Tab"), null);
  assert.equal(nextResultTab("code", "ArrowDown"), null);
});
