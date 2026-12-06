import { test } from "node:test";
import assert from "node:assert/strict";
import { handleComposerKey } from "../src/web/composer-key.js";

test("Enter sends once and Shift+Enter keeps the native newline", () => {
  let sends = 0,
    prevented = 0;
  const event = {
    key: "Enter",
    shiftKey: false,
    nativeEvent: {},
    preventDefault: () => prevented++,
  };
  handleComposerKey(event, true, () => sends++);
  assert.equal(sends, 1);
  assert.equal(prevented, 1);
  handleComposerKey({ ...event, shiftKey: true }, true, () => sends++);
  assert.equal(sends, 1);
  assert.equal(prevented, 1);
});

test("IME candidate confirmation, legacy composing keys and non-Enter keys never submit", () => {
  let calls = 0;
  for (const override of [
    { nativeEvent: { isComposing: true } },
    { nativeEvent: { keyCode: 229 } },
    { key: "Escape" },
  ])
    handleComposerKey(
      {
        key: "Enter",
        shiftKey: false,
        nativeEvent: {},
        preventDefault: () => calls++,
        ...override,
      },
      true,
      () => calls++,
    );
  assert.equal(calls, 0);
});

test("blocked, empty and held Enter cannot submit or insert an accidental newline", () => {
  let sends = 0,
    prevented = 0;
  const event = {
    key: "Enter",
    shiftKey: false,
    nativeEvent: {},
    preventDefault: () => prevented++,
  };
  handleComposerKey(event, false, () => sends++);
  handleComposerKey({ ...event, repeat: true }, true, () => sends++);
  assert.equal(sends, 0);
  assert.equal(prevented, 2);
});
