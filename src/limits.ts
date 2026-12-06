/** Product-level limits shared by the API, worker and browser UI.
 * These are capacity/safety bounds, not model spending or call-count limits.
 */
export const MAX_PROMPT_CHARS = 100_000;
export const MAX_ATTACHMENTS_PER_RUN = 10;
export const MAX_SLIDE_COUNT = 30;

export const MAX_WEB_HTML_CHARS = 1_000_000;
export const MAX_WEB_CSS_CHARS = 500_000;
export const MAX_WEB_JS_CHARS = 1_000_000;

export const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;
export const MAX_MODEL_TEXT_CONTEXT_BYTES = 2 * 1024 * 1024;
export const MAX_MODEL_RESPONSE_BYTES = 16 * 1024 * 1024;
export const AGENT_TIMEOUT_MS = 30 * 60 * 1000;
export const MODEL_STREAM_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const MODEL_HISTORY_MESSAGES = 50;

export const MAX_PROJECT_DATA_VALUE_BYTES = 2 * 1024 * 1024;
export const MAX_PROJECT_DATA_TOTAL_BYTES = 10 * 1024 * 1024;
export const MAX_PREVIEW_MESSAGE_BYTES = 2 * 1024 * 1024 + 16 * 1024;
export const MAX_EXTRACTED_TEXT_CHARS = 1_000_000;
export const MAX_EXTRACTED_TEXT_BYTES = 1_800_000;
