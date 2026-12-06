> **Current execution engine:** the worker uses official DeepSeek Harness, not
> the legacy single-call transport described below. See [DSH integration](deepseek-harness.md).
> Each task may continue dispatching model requests within its timeout. Its `agent_model_calls` ledger
> records each dispatch and shares caps with historical `model_budget` rows.
> Unmetered rows mean not estimated; usage/session logs are private, and actual
> spend must be checked at the provider. No silent fixed-workflow fallback exists.

## DeepSeek Flash / explicit unmetered mode (2026-12-05)

Set `MODEL_API_KEY` to a dedicated server-side key, `MODEL_NAME=deepseek-flash`,
`MODEL_BASE_URL=https://api.deepseek.com/anthropic`. Official docs currently map this
model to DeepSeek-V4.1-Flash-1017. Flash supports user image blocks. The transport
explicitly disables thinking for this official host to keep artifact JSON generation simple.
Only MODEL_API_KEY is used; ambient credentials from other coding tools are never inherited.

`MODEL_BUDGET_MODE=limited` is the default and retains the count_tokens/price/cap policy
below. `MODEL_BUDGET_MODE=disabled` is an explicit operator opt-out of **all application
monetary caps and preflight token counting**. In that mode, MODEL_TOTAL_BUDGET_USD and
MODEL_REQUEST_LIMIT_USD are ignored, even if zero. It does not estimate fees or promise
free usage. Provider charges still apply; no automatic paid retries are added.

Unmetered dispatch still atomically checks the live lease and writes one model_budget
row per run to reject duplicate dispatch. Zero token/rate/reservation fields in these
rows mean **not estimated**, not actual zero cost. Provider response usage is saved with
the task. Never interpret the sum of reservations as total spend after unmetered use.
Timeout, output-length/response limits, sandbox validation and concurrency controls remain.
Changing back to limited mode does not retroactively account for unmetered spend.

The operator explicitly requested unmetered local testing. Do not carry this local choice
into public deployment without a deliberate abuse/cost decision. DeepSeek's documented
Messages interface does not establish count_tokens support; use disabled only deliberately,
not as an automatic fallback when a counter fails.

Sources: https://api-docs.deepseek.com/ and https://api-docs.deepseek.com/guides/anthropic_api/

---

# Model integration

## Implemented transports

The broker supports Anthropic-compatible **Messages**, Volcengine Ark
**Responses** (`MODEL_PROTOCOL=ark-responses`), and an explicit OpenAI Chat
Completions compatibility mode. DSH still speaks Anthropic Messages to the
loopback broker; the broker translates requests and streams for the selected
provider. A provider is never selected automatically after another provider
fails, and no paid fallback model is chosen.

Copy `.env.example` to `.env` locally and configure:

```dotenv
MODEL_BASE_URL=https://api.anthropic.com
MODEL_NAME=<exact model ID available to your account>
MODEL_API_KEY=<API key stored only on the server>
MODEL_TOTAL_BUDGET_USD=5
MODEL_REQUEST_LIMIT_USD=0.50
MODEL_INPUT_USD_PER_MTOK=<verified input USD per million tokens>
MODEL_OUTPUT_USD_PER_MTOK=<verified output USD per million tokens>
```

Never commit `.env`, paste a credential into chat, or prefix these settings with `VITE_`. The backend uses only the project-specific `MODEL_API_KEY` and `MODEL_BASE_URL`; ambient credentials from coding tools are not fallback credentials. Restart the server after configuration changes. A running old process does not gain the configuration automatically. Do not start a second process on the same embedded database directory.

### Volcengine Ark Responses

For Ark, use the account's exact model ID and the `/api/v3` base URL:

```dotenv
MODEL_NAME=deepseek-v4-1-flash-261017
MODEL_BASE_URL=https://ark.cn-beijing.volces.com/api/v3
MODEL_PROTOCOL=ark-responses
MODEL_MAX_OUTPUT_TOKENS=8192
MODEL_BUDGET_MODE=disabled
MODEL_API_KEY=<server-only Ark key>
```

The broker posts to `/api/v3/responses`, translates text, images, tool calls
and tool results, and maps Responses streaming events back to the Messages
events expected by DSH. `MODEL_BUDGET_MODE=disabled` is required for this
route until a compatible preflight token counter is configured. Enforce the
account quota or a provider-side spending limit separately; application
unmetered rows are not billing estimates.

Run the optional one-call transport check without printing the key:

```powershell
$env:ARK_VERIFY_CONFIRM = "1-call"
npm run verify:ark
```

The backend POSTs to `/v1/messages` (or `/messages` if the configured base already ends with `/v1`) with the provider-required `max_tokens` protocol capacity (DeepSeek default: 384K output tokens), artifact-specific system instructions, and one assembled user message. Selected images use base64 image blocks. Documents use typed extracted text/table/notes parts with source locations plus visible lossiness warnings, not original Office fidelity or native PDF input. Selected Office attachments also provide supported embedded raster images as private visual blocks; these are not automatically reusable artifact image IDs. Context includes current artifact, up to 50 recent messages and project-owned asset IDs. Attachments remain untrusted reference data.

## Execution semantics

```text
Browser -> authenticated run admission -> persisted queued task
  -> worker claims lease -> context assembly -> provider token count
  -> atomic durable budget reservation -> one model generation request
  -> JSON/schema + JavaScript syntax or controlled slide layout checks
  -> revision/claim check -> atomic immutable version and success commit
  -> browser preview or version-pinned PPTX export
```

This is a bounded workflow agent, not an autonomous multi-agent/tool-calling loop. No automatic repair loop is implemented. Schema/syntax success is not a statement that arbitrary generated user interactions or visuals passed a browser test. Timeout, HTTP error, truncation or invalid output fails the task and retains the last usable version. Explicit retry creates a new paid attempt linked to the terminal failed/interrupted/conflicted task and based on the current project revision; recovering the draft itself sends no model request.

Bounds:30-minute task/request timeout,16MB streamed response,2MB assembled text and20MB image context. Cancellation propagates to fetch. Monetary and daily run-count limits are disabled by default for this project; concurrency and dispatch fencing remain. Set `MODEL_BUDGET_MODE=limited` deliberately if a deployment needs a monetary ceiling. An interrupted request may already have incurred provider charges; no automatic paid replay is attempted.

## Current verification boundary

A local HTTP stub tests the actual production transport: endpoint path, backend-only headers, model selection, instruction/context payload, usage extraction, HTTP401, truncated output, incompatible response, invalid JSON and already-aborted call. The stub is explicitly **not live AI**, is test-only and is not available as a production fallback.

Still required: a valid account/model, one genuine generation, two edits preserving previous functionality, attachment-grounded slides, real browser operations and download/Office parity. Until those pass, do not describe model integration as accepted or the app as submission-ready.

## Monetary reservation policy

The Messages-compatible endpoint must also support `POST /v1/messages/count_tokens` for the exact model/context (or `/messages/count_tokens` when base URL ends with /v1). Missing/non-numeric/invalid counts, unsupported counter routes, absent price configuration, a single-request ceiling violation or exhausted total budget all fail closed before generation. This narrows transport compatibility explicitly; do not assume all Messages proxies implement the counter. Token-count endpoints must be verified as non-billable for the chosen provider; this has not yet been checked with a live account.

Amounts are integer micro-USD. Reservation = ceil(1.10 × (counted input tokens × configured input price + 12,000 maximum output tokens × configured output price) / 1,000,000). No prompt caching, batch or auxiliary paid tools are requested. Pricing must match the selected model, image token handling and any provider surcharges. A 10% margin is not a promise against arbitrary provider pricing changes. Taxes/FX/account-level fees are not included; retain a provider-side hard limit.

All API/worker roles share the model_budget database ledger and serialize reservation using the quota guard. One reservation per run prevents automatic duplicate dispatch. The sum of **all historical reservations** must stay within MODEL_TOTAL_BUDGET_USD; no daily reset, no automatic release/refund on success, HTTP failure, timeout, interruption or process restart. A retry creates a new run/reservation. Raising the configured total increases permitted cumulative spend; never delete ledger rows to reclaim apparent unused capacity during an active deployment. Reprovisioning/clearing the database also clears this application accounting and is not a safe way to reset a live budget.

Local tests prove concurrent admission, exact arithmetic, stale claims, replay refusal, counter/price rejection and actual process-restart persistence using PGlite. They also assert that rejected counter/budget checks do not send a generation POST and that HTTP errors retain reservations. Real PostgreSQL17 multi-process reservation, duplicate-dispatch refusal, worker-concurrency and killed-worker recovery checks now pass using an explicitly non-AI HTTP fixture and local object bytes; see [exact scope](infrastructure-verification.md). Local PostgreSQL service restart, real S3-compatible service and combined PostgreSQL/S3 checks now pass within the documented local scope; live provider billing and public-deployment acceptance remain unverified. See [updated infrastructure evidence](infrastructure-verification.md).

### Workflow strategy boundary

`src/workflow.ts` defines the fixed generate-validate-v1 strategy and abort checks. `src/jobs.ts` owns lease-fenced state transitions, upload and atomic version commit. `src/handlers.ts` owns artifact-specific preparation/generation/validation; `src/model-context.ts` assembles authorized attachment/history context; `src/model.ts` owns provider transport. Deterministic validation tools are permission/schema/timeout bounded, not model-selected shell tools. Tests in worker-flow.test.ts exercise the actual worker with a local HTTP stub, including two web edits and edited slides/PPTX. They are not real model calls.

Opt-in real-provider workflow: [live-acceptance.md](live-acceptance.md). Its script does not substitute stubs; its own regression tests are explicitly non-AI. Browser behavior, grounding semantics, Office visuals and public-delivery gates remain separate.
