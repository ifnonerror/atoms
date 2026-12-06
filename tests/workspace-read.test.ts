import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeWorkspaceText } from "../src/dsh/workspace-plugin.js";

test("workspace_read returns UTF-8 text without changing ordinary files", () => {
  assert.equal(
    decodeWorkspaceText(Buffer.from("task 内容\n", "utf8"), "task.md"),
    "task 内容\n",
  );
});

test("workspace_read rejects PPTX/PDF binaries with an actionable recovery hint", () => {
  assert.throws(
    () =>
      decodeWorkspaceText(
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]),
        "template.pptx",
      ),
    /only accepts UTF-8 text.*template\.pptx.*plan\.json.*builder/i,
  );
  assert.throws(
    () =>
      decodeWorkspaceText(
        Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00]),
        "paper.pdf",
      ),
    /only accepts UTF-8 text.*extracted \.txt.*sources\.json/i,
  );
});

test("workspace_read rejects NUL bytes and invalid UTF-8 instead of leaking decoder internals", () => {
  assert.throws(
    () => decodeWorkspaceText(Uint8Array.from([0x61, 0x00, 0x62]), "data.dat"),
    /appears to be binary/i,
  );
  assert.throws(
    () => decodeWorkspaceText(Uint8Array.from([0xc3, 0x28]), "unknown.dat"),
    /not valid UTF-8.*Do not retry/i,
  );
});
