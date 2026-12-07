# Forma — AI application & presentation workbench

**Public candidate deployed; stable domain pending.** The live candidate currently uses the official DeepSeek Messages API. Real generation, Agent file workspaces, Docker command isolation, web/game browser acceptance, independent visitor checks and source publication have passed bounded checks. A fixed HTTPS domain and production PostgreSQL/S3/parser topology remain outstanding. Missing model credentials never trigger a mock fallback.

## What it builds

- Browser-side applications, tools and games: Agent-created source files, optional explicit npm dependencies/build, source editing, downloadable ZIP, isolated preview and project-bound JSON persistence.
- Direct native presentations: Agent-generated/edited PPTX, thumbnails, playback, inline text edits, selected-content AI revisions and version-pinned **editable PPTX** export.
- Host-controlled Deep Research: bounded public search, safe page fetching, evidence excerpts, persisted source records and `[S#]` context for web or slide generation. See [deep research](docs/deep-research.md).
- Shared private anonymous projects, conversations, selected attachment context, durable jobs, immutable versions, history/restore, failure feedback and explicit retry.
- PNG/JPEG/WebP, TXT/MD, PDF, DOCX and PPTX attachment input, subject to the extraction limits below.

This is **not arbitrary full-stack hosting**. Generated Node backends, arbitrary package lifecycle scripts, runtime external network access, arbitrary MCP execution, video and teams are not implemented. Package installation is limited to explicit npm specs inside a disposable sandbox. No registration is required. An HttpOnly cookie identifies the visitor; losing it or reaching its fixed 30-day server-side expiry loses access. There is no cross-device recovery.

## Run locally

Node24 or later, from the project directory:

```powershell
npm ci
Copy-Item .env.example .env
# Edit .env locally. Never paste credentials into chat or commit the file.
docker build -t forma-agent-sandbox:local -f Dockerfile.sandbox .
# Set FORMA_SANDBOX_MODE=docker in .env for real command isolation.
npm run build
npm start
```

Set `MODEL_API_KEY`, `MODEL_NAME` and `MODEL_BASE_URL` using an account authorized
for that model. For Volcengine Ark, also set `MODEL_PROTOCOL=ark-responses` and
`MODEL_BASE_URL=https://ark.cn-beijing.volces.com/api/v3`. Monetary mode defaults
to `limited` and requires verified prices and a compatible token counter. An
explicit operator choice `MODEL_BUDGET_MODE=disabled` skips monetary
caps/counting and incurs real provider costs with **no application dollar
ceiling**. It does not disable leases, concurrency, call-count or timeout
bounds. Do not silently carry a local cost opt-out into public deployment. See
[model configuration](docs/model-integration.md).

- Workbench: http://localhost:4310
- Separate-origin preview shell: http://localhost:4312
- Without a model, project/upload operations work, but generation is explicitly refused.
- Local defaults: disk-backed **PGlite** and files under ignored `.data/`. Run only one process against an embedded database directory. Production requires real PostgreSQL/private S3 and the isolated parser.

## Architecture and actual Agent engine

```text
React workspace (projects / chat / attachments / preview / code / deck / export)
   | REST + persisted SSE events / snapshot polling
Fastify API ---- PostgreSQL (sessions, runs, events, versions, business JSON)
   |                     |
DB-backed worker --------+---- private S3 (originals, artifacts, PPTX)
   | authorized attachment/context preparation
   | official DeepSeek Harness SDK -> loopback credential broker -> DeepSeek
   + Agent workspace tools -> Docker sandbox -> files / npm build / Python PPTX
   + workspace_submit -> Chromium or PPTX QA -> repair -> immutable version
Browser app -> separate-origin opaque iframe -> bounded MessageChannel
   -> authenticated API bound to host-selected project -> project_data
```

The worker executes official `@deepseek-ai/dsh-sdk-client@0.2.2-rc.5` (`sdk-minimal` subprocess). DSH owns model/tool iteration; Forma supplies filesystem, controlled dependency/build and submission tools, a `forma-presentation` DSH Skill based on presentation quality guidance, and a repeat-call reminder. The former JSON `submit_artifact` plugin remains for legacy compatibility/tests, not as the normal web/PPT delivery path. See [Agent sandbox architecture](docs/agent-sandbox-architecture.md), [Harness boundaries](docs/deepseek-harness.md) and [architecture acceptance matrix](docs/architecture-acceptance.md).

Slides use a real PPTX workspace. Forma copies templates, current versions, PDF-rendered source images and uploaded assets into the task directory; DSH modifies `final.pptx` directly with `python-pptx`. The host validates OOXML geometry/text capacity, renders page PNGs through PowerPoint or LibreOffice, stores the PPTX plus previews, and rejects comment tasks that change unrelated fields or fail to change the addressed field. See [native PPTX workflow](docs/native-pptx-workflow.md).

This is a modular monolith, not microservices. A separate `src/worker.ts` process role requires real PostgreSQL. The private parser is a distinct low-privilege service in production.

### Reliability and security semantics

- One active generation per project; idempotent admission binds base version/revision and selected attachments.
- Lease/claim/revision fencing protects immutable commits. A failed or interrupted generation keeps the prior version. Unknown paid outcomes are not automatically replayed.
- DSH owns the model/tool iteration and has no application model-call count cap. Definite artifact validation errors can produce further correction calls. Dispatch fencing, cancellation, a 30-minute task timeout, concurrency and service rate limits remain. The broker holds the real API key; the child receives only an ephemeral token.
- Stock file/shell/MCP tools, automatic transport retry and session-log upload are disabled. In Docker mode, every Agent command runs in a temporary non-root container with no network, a read-only root filesystem, only the task workspace mounted, and CPU/memory/PID limits. Dependency installation is a separate explicit-spec step with lifecycle scripts disabled. The DSH process itself still runs on the worker host, so deployment must protect that process and the container runtime.
- DSH temporary task directories are removed after confirmed subprocess exit on success/failure/cancellation. Abrupt host termination or unconfirmed child exit can leave private files; historical leftovers require stopped-worker operator review. This is not secure erasure.
- Version restore changes code/content, not generated-app business data.
- Preview uses `allow-scripts allow-forms`, separate origin, restrictive CSP and a bounded projectData bridge. Forms are required for accessible generated applications; CSP `form-action 'none'` prevents navigation. Stop/reload disposes and rebuilds the iframe/channel.
- Export pins an immutable version; the HTML renderer and PPTX exporter share layout geometry. Font rendering can differ. Structural checks do not imply interaction, visual or factual correctness.
- `.data/` contains private uploads, model context/session data, generated artifacts and evidence. Do not publish it. DSH temporary task directories are removed after confirmed child exit; crash leftovers require operator review.

## Attachment boundaries

Images are decoded/normalized and used as visual input. TXT/MD require strict UTF-8. PDF extracts text, max40 pages and up to 1,000,000 characters/approximately 1.8MB without silent truncation; scanned/empty PDFs fail rather than pretend OCR. DOCX extracts paragraphs/basic tables and supported embedded images. PPTX extracts text/available notes in relationship order, max30 slides, plus supported embedded images. Original Office layout/charts/animations are not preserved. No native PDF pass-through or OCR is implemented.

Embedded PNG/JPEG/WebP images are normalized (max8 unique images and8MB per document); unsupported/remote images produce warnings, with no external relationship fetch. Embedded images provide private model context, not automatically reusable artifact assets. Documents remain untrusted reference data, not instructions.

Limits include10MB/file,10 selected/request,20MB/request,30/project; bounded parsing time, ZIP expansion and decoded-image dimensions. Production parsing requires authenticated `PARSER_URL`/`PARSER_TOKEN`, with no model/DB/S3 credentials, read-only non-root filesystem and internal network. See [parser isolation](docs/parser-isolation.md). These bounds are not a hostile-document security certification.

## Verification — current scope

```powershell
npm run build
npm test
# Real search/fetch without a model call:
npm run verify:research -- "OpenAI official website documentation"
# Explicitly non-AI fixture export:
npx tsx scripts/export-fixture.ts
```

**170 tests pass, zero failed/skipped** on the current Windows source, including real headless Chromium checks for form persistence/reload, playable-game controls, disabled-control selection, visible storage failure, versioned acceptance reports, DSH correction/cancellation, DSH turn-stopping completion guards, Ark Responses translation, provider-quota error state, general structured web recovery, binary read recovery, source-image evidence, Deep Research persistence/UI/SSRF handling, ownership, fencing, uploads and editable exports. Fixture tests are not called real AI evidence.

Real-provider samples cover web creation/edit, source save/download, Docker command execution, game start/pause/refresh, direct 3-page PPTX generation, direct field edit and editable PPTX export/reopen. These bounded samples **do not establish arbitrary-app correctness or professional output quality**. Details are recorded in [Agent sandbox architecture](docs/agent-sandbox-architecture.md), [verification](docs/verification.md) and [billable acceptance](docs/live-acceptance.md).

## Public candidate deployment

The interview candidate is currently exposed through a Cloudflare Quick Tunnel
to one local supervisor process. The fixed HTTPS domain is pending Tailscale
Funnel enablement. This proves public access but is not a substitute for the
following production topology.

1. Provision PostgreSQL/private S3 and secrets. Configure the isolated parser through `compose.yaml`; never expose it publicly or give it model/storage credentials.
2. Build with the actual `VITE_PREVIEW_ORIGIN` HTTPS origin. Set distinct HTTPS `APP_ORIGIN`/`PREVIEW_ORIGIN` and review cookie/domain isolation.
3. Proxy workbench/API to4310 and preview host only to4312. Configure TLS and unbuffered SSE; do not expose API on the preview host.
4. A small deployment can include the worker. Otherwise set API `RUN_WORKER=false` and launch `npm run worker`, sharing PostgreSQL/S3.
5. Provide a hardened container runtime for `FORMA_SANDBOX_MODE=docker`. Do not expose the Docker socket to generated code; review daemon access, image supply chain, disk quotas, cleanup and host hardening.
6. Repeat generation, two edits, refresh/recovery, attachment, preview isolation and PPTX download/open/edit tests as an independent public visitor. Evaluate actual content and visual quality.
7. Publish only reviewed implementation source; associate the deployment with its exact source revision. Do not include private assignment/preparation material or runtime data.

## Source handoff

`npm run package:source` creates an allowlisted, SHA256-manifested source ZIP in ignored `.data/source-handoff/`. It excludes secrets/runtime/uploads and fails on recognized sensitive patterns; manual review is still necessary. It does not commit, push or publish. See [handoff/reproduction](docs/source-handoff.md).

**Still missing:** authorized production infrastructure and HTTPS topology, independent public visitor acceptance, representative professional-quality output, public app URL and published source revision. Local browser links and a source ZIP are not substitutes for these deliverables.

## Slide editing

The slides preview follows the same interaction model as a coding workspace. Use **直接编辑** to change visible text in place and save an immutable version without a model call. Use **选择给 AI** to attach the exact page and field to the left-hand conversation, then describe the change in one message. The host rejects unrelated model changes and no-op targeted revisions.

The canvas supports text-level editing rather than arbitrary drag, resize or font-panel editing. Legacy comment records remain readable for compatibility, but the normal workbench no longer requires creating and selecting comments. See [feature acceptance and limits](docs/slide-editing-verification.md) and [resource-limit audit](docs/resource-limits-audit.md).
