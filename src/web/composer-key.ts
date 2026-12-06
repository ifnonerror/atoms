/** Shared by both composers; IME confirmation must never submit a draft. */
export function handleComposerKey(
  event: {
    key: string;
    shiftKey: boolean;
    repeat?: boolean;
    nativeEvent: { isComposing?: boolean; keyCode?: number };
    preventDefault: () => void;
  },
  canSend: boolean,
  send: () => unknown,
) {
  if (
    event.key !== "Enter" ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229
  )
    return;
  event.preventDefault();
  if (canSend && !event.repeat) void send();
}
