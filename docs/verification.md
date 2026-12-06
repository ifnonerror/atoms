# Verification ledger

This is an evidence ledger, not a completion declaration. Default automated test fixtures are deterministic and explicitly non-AI. Separate local real-provider/browser/Office evidence is recorded below. Production persistence deployment and public fresh-user end-to-end acceptance have not passed.

## Current evidence

| Requirement | Authoritative evidence | Scope / remaining gap |
|---|---|---|
| Buildable application | `npm run build`: TypeScript + Vite success | Not a deployed application |
| Backend checks | `npm test`:89 passing tests on the current Windows source; current clean-source/Linux reproduction is recorded separately below | Default suite uses PGlite/local files; separate actual PostgreSQL17 and SeaweedFS4.56 restart/combined tests passed below; cloud/TLS topology remains unverified |
| Anonymous project / data access | Distinct session API tests reject foreign project/data/export access | No independent public penetration test |
| Attachment processing | Real multipart -> parser -> DB test; Office/PDF/image worker tests | Native PDF visual context/OCR and faithful Office layout not supported |
| Preview persistence | Real model-generated task board add/complete/search/edit/save, two AI edits and reload retained task data | Sample workflow, not arbitrary app correctness |
| Editable PPTX | Real image-grounded four-page export opened/rendered, native title edited in a copy and reopened; three six-page theme exports rendered | Fonts can differ; content and design quality need review |
| Version restore | Snapshot restore retains business data and checks revision | Production commit function rejects expired/old claims and detects base revision conflicts in PGlite; real PostgreSQL stale-claim rejection now passes separately; real public multi-tab tests remain pending |
| Task recovery | Expired model lease marked interrupted; explicit retry; ordered events | Actual child process starts both listeners and local project survives process restart; production crash/restart and real paid-call behavior remain pending |
| Export | Browser-owned real deck downloaded and opened/rendered in PowerPoint; page2 compared with pinned playback | Selected artifact/page comparison, not pixel-identical certification |
| Deployment guard | API-only production role rejects missing DB/S3 and unsafe origins before creating DB | No production infrastructure has been provisioned |
| Dependency advisories | npm public registry audit:0 known advisories, including dev dependencies | Not an application security certification |
| AI generation | Real DeepSeek generation, two web edits, document/image-grounded slides and title-only edits passed locally | Sample coverage only; model responses can still fail or invent unsupported claims |
| Public handoff | Dockerfile, environment sample, deployment instructions and cleanly reproduced allowlisted source archive exist | **No public app URL or published source yet**; intended GitHub remote is configured |

## Local commands

```powershell
npm install
npm run build
npm test
npm audit --registry=https://registry.npmjs.org
npm start
```

Requires Node24+. Local PGlite is single-process; a separate worker requires actual PostgreSQL. Do not open the same embedded DB concurrently from scripts and the running service. Local fixture scripts are never part of production bootstrap and reject NODE_ENV=production.

## Current release gates

Local real-provider configuration and selected app/slide journeys are established. Original historical entries below retain earlier state; use the current evidence and latest dated updates for present acceptance.

1. Broaden runtime/adversarial and dense-content acceptance. Small synthetic samples are not a universal semantic or visual guarantee.
2. Deploy actual distinct HTTPS builder/preview origins, durable PostgreSQL/private S3 and the hardened private parser. Repeat restart, ownership and job recovery checks there.
3. Deliberately configure and document public cost/abuse handling. The operator opted out of local monetary caps; do not claim a provider hard cap was configured.
4. Have an independent public visitor complete create, modify, reload, export and reopen without developer instructions.
5. Publish only sanitized reviewed source and map the tested app to that exact revision.

No gate may be marked passed merely because its code exists or a narrower test passed.

## Latest reliability regression

- `npm run build` succeeds; `npm test` passes31 tests. The startup smoke launches the actual server, verifies API and preview listeners, creates a private project, terminates the process, restarts with the same isolated disk DB and reopens it with the original visitor cookie. This is local development-adapter evidence, not PostgreSQL/S3 or graceful Windows signal semantics evidence.
- The worker uses the same `commitGeneratedVersion` function exercised by deterministic tests: expired claims reject; recovered old workers cannot clear a newer active run; base-revision conflicts preserve the current version; valid commits create exactly one version and assistant message, and a repeated commit rejects.
- Generation/validation events are now gated by live claim/status/lease checks rather than writing events after a no-op stage update.
- Submission clears only the sent draft, not a newer draft entered while the request is pending. Real slide thumbnails render the same version-bound layout as the large preview; their new visual appearance still needs browser acceptance with a slide project.
- The latest workbench build was reloaded in the built-in browser. The explicitly non-AI data-bridge fixture still displayed its previously saved task after reload.

Still no successful live model call, real production infrastructure or public handoff. These regression fixes do not change the release gates above.


## Latest architecture-alignment audit

- Fixed 30-day session expiry is now enforced by the server as well as the cookie. An expired identity cannot read its former private projects; a fresh identity does not inherit them. No automated retention/deletion policy is implemented yet.
- Project (30 per visitor) and attachment (30 per project) admission is serialized in database transactions. Concurrent near-limit requests pass against PGlite; actual PostgreSQL concurrency acceptance is still required.
- Export creation/reuse always returns its immutable version ID and selects the declared PPTX exporter. Late UI poll/request results are ignored after project switching. Workspace reset removes the old artifact before opening a different project.
- Idempotency-key reuse must match the original request payload. Explicit retry references must point to a terminal failed/interrupted/conflicted run in the same project.
- Recovery and commit now consistently acquire project then run locks. PostgreSQL startup DDL uses a transaction-scoped advisory lock. Repeat initialization preserves identities/data in local tests; neither change has real multi-process PostgreSQL evidence yet.
- The host preview bridge is production-used, extracted and tested: safe IDs/keys/methods, UTF-8 message bound, 8 simultaneous data operations, 120 requests/minute, 10 runtime-error reports/minute, duplicate-pending rejection and disposed-channel late-result suppression. The shell caps pending operations at32. Disposing a channel does not undo an already admitted database write; such a write remains scoped to the original project.
- Latest command evidence: TypeScript/Vite build success;29 tests pass,0 fail,0 skipped, about12.8s. Browser reloaded the latest frontend and the previously saved fixture task was still visible. A new iframe typing/save attempt could not be completed because the browser automation reported input-focus/clipboard target mismatch; this attempt is **not** recorded as a successful new save. Earlier full browser save/reload evidence remains narrower fixture evidence.
- The long-running local backend was not restarted in this audit. New server code is exercised by isolated startup tests, not silently represented as running on the existing4310 process.
- Another Docker PostgreSQL image pull failed with Registry EOF. No production database/storage evidence was gained. The model, production infrastructure, provider spend cap, public delivery and generated-deck visual gates above remain open.


## Playback implementation and browser acceptance

- Production `SlidesPreview` owns the shared large preview, actual slide thumbnails and playback entry. Playback pins the initial deck/version rather than mixing later polling updates into a running presentation. Closing only writes back its page index if the preview version still matches.
- Browser-filling overlay supports arrows, Space, PageUp/Down, Home/End and Esc; it traps focus, makes background content inert, restores focus/body scrolling, and does not require native fullscreen permission.
- Build passes and31 tests pass,0 failures/skips. Two new tests cover navigation boundaries and rendering of actual shared thumbnails/playback entry. The npm test command includes `.test.tsx` files explicitly.
- The isolated `scripts/playback-fixture.ts` imports the actual production component without touching the running embedded DB. Built-in browser observed: enter playback, Right to page2, Esc returns preview on page2 with focus on playback trigger, thumbnail selects page3. Screenshot of Chinese two-column page showed no observed clipping at1280×720. Browser acceptance preceded the small background-inert accessibility hardening; that final hardening is build/test-covered but not yet re-exercised in browser.
- Fixture data is explicitly non-AI. This closes basic playback/thumbnail behavioral evidence only, not live generated deck, real export/download parity, production persistence or public acceptance gates.

## Controlled tables and theme presets (latest: 34 tests)

- Build succeeds;34 tests pass,0 failures/skips. Added controlled table schema/rectangularity/mixed-content/overflow/native-PPTX-text test, theme-input/idempotency test and all-preset shared-layout/export-color test.
- Built-in browser on isolated4326 fixture observed third-slide table, playback background excluded from accessibility tree, complete table contents, Esc restoring third-slide preview and playback-button focus. Screenshot showed no observed cell clipping. This re-exercises final background-inert changes.
- Installed PowerPoint opened `.data/verification/table-fixture.pptx`:12 native text shapes; a status cell changed from 待真实验收 to 已编辑验证; saved `table-edited-verification.pptx` and rendered `table-edited.png`. Render inspected: edited cell present, no observed clipping. Cells are independent native text/shapes, not a PowerPoint table widget. Files are ignored explicit non-AI fixtures.
- Three presets serialize into generation input; job admission rejects web themes and changed theme with reused idempotency key. Model-context includes requested theme, and selected theme is deterministically applied to returned Deck before validation/version commit. Current long-running backend predates these changes; no claim of live-model acceptance, selector browser acceptance or all-theme Office visual review.
- All prior model/production infrastructure/spend cap/public delivery gates remain open.


## Latest regression update (39 tests)

- Build succeeds;39 tests pass,0 fail/skip. The latest isolated child-process startup still opens both real listeners and persists a private project through restart. Long-running local backend on4310 remains older; no claim it runs these newer server changes.
- Extracted production ThemePicker is rendered in tests and used by the4327 explicit non-AI fixture. Browser selected/applied paper and midnight to the shared preview/playback; installed PowerPoint rendered forest/paper/midnight table fixtures and the contact sheet was visually inspected without observed clipping. This is component/export evidence, not an end-to-end AI generation flow.
- Persisted current-exporter job is included in authorized project snapshots; reopen route and foreign-visitor/DTO privacy tests pass. Browser refresh/download restoration is not yet exercised in the actual workbench.
- Production retry helper restores prompt, attachments, theme and prior terminal run ID. UI sends retryOf only after explicit recovery, clears it after admission and on workspace switch, and uses the current project revision. Helper and backend retry ownership/status tests pass; new UI behavior still requires browser acceptance.
- Production exporter now checks required OOXML parts, exact page count/order, native text and absence of macros/external relationships before storage. Corrupted page count/order and external-link regressions reject. This is a sanity gate for our controlled exporter, not a general OOXML validator or Office visual proof.
- Test-only local HTTP server exercises actual generate transport: request path/auth/model/context, successful typed parse/usage, HTTP401, max-token truncation, incompatible response, invalid JSON and abort. No paid API request or live AI success is implied.
- Release gates above remain open. See model-integration.md for configuration and exact workflow boundaries.


## Attachment context increment (41 tests)

- TypeScript/Vite build passed;41 tests pass,0 fail/skip. New tests cover DOCX paragraphs/entities/basic rectangular table extraction, image provenance/hash/pixels, ignored remote images, rejected DTD/entity declarations, and actual PPTX speaker-note extraction.
- PPTX fixture is exported by the production exporter, parsed by the actual worker and persisted by processAttachment; its embedded image is stored at a claim-scoped private object key, then included in actual buildModelContext only when selected. Cross-project reference rejects; unselected documents add no image blocks; project snapshot exposes no private asset keys/base64. This is deterministic non-AI evidence.
- New normalizations contain contentHash, mode and typed parts with document locations. PDF text parts retain page numbers. DOCX paragraphs/tables and PPT slide/notes locations are retained. Source content is untrusted and is not promoted to instruction authority.
- PNG/JPEG/WebP embedded images are supported; max8 unique images/8MB converted bytes per document,24M decoded pixels/image. Unsupported raster/vector formats and remote references generate warnings, not hidden network requests. Original page layout/charts/animations are not reconstructed. These limits and worker heap/timeout are not a native-memory sandbox or hostile-document security certification.
- Existing normalized text-only attachments keep working; richer data requires re-upload, no silent backfill against a running embedded DB. No live model, production storage, public delivery or end-to-end browser acceptance gate is closed by these parser tests.


## Export ordering and real workbench recovery (44 tests)

- Build and44 tests pass (0 fail/skip). Production DB migration adds a global export request sequence plus per-job state revision. Request sequence serializes user intent across versions/cached requests/retries; revision orders same-job worker states. Decimal strings avoid JS integer rounding. Heartbeats do not change visible-state revision.
- Regression tests cover delayed queued/running snapshots after success, newer different-job responses, failed-to-queued retry, cached earlier-version requests, sequence values above Number.MAX_SAFE_INTEGER, legacy sequence0 ties, actual worker generation and authenticated PPTX bytes. Sequence is not a billing ledger.
- Built-in browser exercised the actual current workbench at isolated localhost4330: opened labeled non-AI slide fixture1, clicked Export, observed progress, refreshed and saw succeeded/version-specific download, downloaded presentation-ad78766e.pptx, switched to fixture2 (no stale download), reopened fixture1 (download restored). No production fixture routes/fake model were added. Browser and HTTP/worker tests are separate evidence from model generation.
- Installed PowerPoint opened that exact downloaded file:2 slides,8 native text shapes; cover rendered to ignored .data/verification/browser-export-final.png and visually inspected without observed clipping. Earlier native text editing/image selection evidence remains separate. No new claim of real-AI export parity.
- Poll responses now also check the still-active project before merging. Cross-tab changes are reconciled when project snapshots are fetched; automatic idle-tab notification is not implemented.
- Latest PostgreSQL17-alpine pull again failed registry HEAD with EOF; no Postgres image/container exists locally. This is not an infrastructure pass. Live model credentials/exact model, real PG/S3, provider spend cap, public deployment and public-source delivery remain required gates.

## UI, budget and validation report update (2026-12-05)

- Atoms-referenced real dashboard/workbench layout, actual recent projects, responsive mobile shell and result-tab keyboard mapping implemented. Browser evidence is limited to the non-AI fixtures recorded in docs/ui-reference.md; ArrowRight/End/Home selection and focus were also verified in the actual built browser workbench.
- Shared model_budget ledger, integer USD pricing, provider count_tokens requirement, atomic conservative reservation, per-request/cumulative ceilings and one dispatch reservation per run implemented. 52 tests pass, zero failed/skipped; build passes. Tests include rejection before generation HTTP requests and an actual child-process restart retaining reservations.
- Live provider counter/pricing/billing and production PostgreSQL multi-worker enforcement remain unverified. Provider-side hard cap is still required. No new live AI or public-deployment acceptance claim.

- New immutable version commits bind deterministic check records to the server-owned version ID and timestamp with explicit evidence, while not_run entries have null evidence. Commit + authorized project snapshot tests confirm persistence and API parity. Existing legacy fixtures are not backfilled or presented as newly checked. New reports UI timestamp rendering has not yet been exercised with a newly committed live-model result.


## Handler lifecycle, tools and private object maintenance

The worker now explicitly calls the shared prepare → generate → validate lifecycle, then uploads and atomically commits an immutable version. Provider transport is separate from context preparation and artifact-specific output policy. Validation runs through the deterministic ToolRegistry with schema, permission, timeout and worker-abort propagation; it is not autonomous multi-agent execution or a CPU sandbox. PPTX exports use an exporter-version adapter with pinned project/version identity and controlled compatibility warnings.

The private storage maintenance command defaults to dry run. With an explicit --apply it removes only recognized objects older than 24 hours, after locked reference checks; live tasks, original/derived attachments, saved versions/exports and retained conflict candidates remain protected. See [maintenance policy](storage-maintenance.md). S3 operations remain unverified. See the dated update below for the subsequent real PostgreSQL multi-process checks.

Run/event/version API responses now allowlist browser fields instead of returning worker claims, usage records or private object keys. Both snapshot and SSE event serialization use the same event DTO.

Latest full local regression: TypeScript/Vite build passed; 59 tests passed, zero failures/skips. This includes handler context/type/abort checks, real registered validation, pinned adapter output, orphan dry-run/apply protection and authorized API metadata isolation. One initial DTO test encountered previously queued fixtures' real global quota; the test was corrected to use an independent DB fixture, not by relaxing production limits. This is local PGlite/filesystem and deterministic transport evidence, not a live AI or public release pass.

Maintenance CLI smoke: `npm run storage:gc` exited0 against a fresh isolated temporary database and returned apply=false/deleted=0; this verifies the default non-deleting entry point, not production storage.


## Workflow, warning persistence and real infrastructure update (2026-12-05)

- Current Windows build passes;65 tests pass with zero failed/skipped, including actual worker execution, selected attachment/theme/edited-version export, export warning persistence and attachment-status access isolation. This supersedes historical59-test results, without changing their recorded scope.
- fixedWorkflow now calls prepare/generate/validate in an explicit abort-aware strategy. VideoJobAdapter is types only; no service/provider or public video action exists.
- Export warnings persist in PostgreSQL and public allowlisted export DTOs; HTML escapes their text. Built-in browser: current backend exported non-AI fixture2, showed version f029d970 download plus Office font warning, refreshed and retained both. Screenshot inspection found the explanation visible below the download strip. Old cached exports have an empty warning list until a new export is produced; they are not backfilled with fabricated adapter output.
- The official PostgreSQL17 image was subsequently pulled from public.ecr.aws/docker/library/postgres:17-alpine.7 opt-in checks passed with independent Node processes: fresh concurrent migration, per-project admission, idempotent admission, global outstanding quota, shared monetary reservation/replay rejection, two workers/two queued projects with concurrency=1, killed-worker recovery and stale-claim commit refusal. The script creates/drops its own random test DB. Its provider is a local non-AI HTTP fixture and object bytes use local files. It does not prove S3 or PostgreSQL service-restart persistence.
- Actual Docker build passed using the official Node24 mirror, without Docker daemon changes. All65 tests passed inside the Linux image as the non-root runtime. A separate UID/writability check returned uid1000 and writable /app/.data. Preview.example.invalid is only a build-test placeholder, not a deployed preview origin.
- Reproduction/safety boundaries: [infrastructure verification](infrastructure-verification.md). Missing live model account/key/exact model, real attachment-grounded deck acceptance, least-privilege parser isolation, S3, public HTTPS deployment and sanitized public repository remain gates.

## Isolated parser acceptance (2026-12-05)

Current build and full regression:69 passed,0 failed/skipped on Windows and in the rebuilt Linux/non-root Docker image. Production startup now requires the private parser endpoint/token. The local adapter is development-only when no endpoint is set; service failures never fall back to credential-bearing local parsing.

Actual hardened Docker acceptance passed: read-only rootfs, UID1000, CapEff0, NoNewPrivs1, bounded memory/CPU/PIDs/tmpfs, no published ports, no model/database/S3 variables, rootfs write denied and external TCP egress denied/timed out. Authenticated HTTP parsing succeeded for MD/PNG/DOCX/PPTX and rejected corrupt PNG. Process integration tests additionally parsed JPEG/WebP/TXT/PDF and checked auth, busy release, secret-env rejection, strict schema/hash/image-reference/dimension validation and redirect rejection. See [parser deployment and limits](parser-isolation.md).

The internal network still permits contact with its members, including the app; no claim of absolute network isolation or hostile-document security certification is made. Production deployment of this profile, live-model quality, actual S3, PostgreSQL service restart, Office visual acceptance, public HTTPS and sanitized public source remain unverified release gates.

Follow-up: remote Office integration now also checks actual embedded PNG provenance/references and DOCX table preservation; Windows build/all69 tests passed again. Rebuilding the image after these test-only additions hit an ECR metadata network timeout (terminal build failure, not a background job). The earlier isolated-parser image build and Linux69 pass remain valid for their captured tree; a current-source read-only bind-mounted Linux rerun is recorded separately in .data/docker-parser-current-source-tests.log. No Docker daemon/proxy configuration was changed.
Current-source Linux rerun completed:69 passed,0 failed/skipped (.data/docker-parser-current-source-tests.log), including the new embedded-image/table assertions. This was the existing verified image with current src/tests mounted read-only, not a newly built release image.

## Real storage restart acceptance (2026-12-05)

- Windows TypeScript/Vite build and full69-test suite pass,0 failures/skips (.data/infrastructure-build.log and .data/infrastructure-regression.log).
- The opt-in real PostgreSQL service-restart test first found a genuine API crash on unhandled pg.Pool idle-client errors. The implementation now handles that event without printing raw connection details or replaying queries, and bounds new connections at3s. The same API process survives a stopped PostgreSQL service, fails data access while unavailable and reconnects after restart. Project/revision/version, business JSON and pinned PPTX bytes are unchanged. Test-generated container/volume only; local object storage, non-AI artifact.
- Real SeaweedFS4.56 S3-compatible service acceptance passed: actual adapter put/get/list beyond500 keys/delete, anonymous/bad credentials denied; actual API upload/parser/version/export/download; actual S3 service restart with identical object/PPTX bytes and same app process. The test model is explicitly non-AI and metadata is PGlite, not live PostgreSQL+S3/cloud acceptance.
- [Commands, cleanup safety, exact scope and binary provenance](infrastructure-verification.md). No model/public-deployment/Office visual gate is marked passed by these infrastructure checks.

Follow-up combined run: all three S3 stages also pass with real PostgreSQL17 metadata in a fresh opt-in test database (.data/s3-postgres-combined.log). That random database was removed after the check. All7 PostgreSQL multiprocess checks pass after the pool fix; latest-source Linux/non-root69 tests pass with0 failures/skips using read-only src/tests mounts in the existing verified image. Production TLS/private-parser topology and real AI/public/Office acceptance are still separate gates.

## 2026-12-05 — opt-in live-provider acceptance harness

Added `scripts/verify-live.ts`, `npm run verify:live`, and three harness tests. The command uses the running server's real API paths for three web generations, attachment upload/parse, two slide generations, pinned editable-PPTX download and separate-session access rejection. It checks parent lineage, immutable originals, API data retention, source number markers, exact title-only edit preservation and package structure. Success explicitly leaves browser behavior, semantic/visual quality, Office parity, provider authenticity/billing, independent public visitor and public source delivery unverified.

Without explicit five-paid-requests confirmation it exits1 before network/evidence creation. Tests use a non-AI mocked API and real locally generated PPTX bytes only to check harness correctness; they do not prove provider acceptance. No model credentials have been added; a real run remains a release gate. Reproduction and privacy/cost/timeout limitations: [live-acceptance.md](live-acceptance.md).

## 2026-12-05 — stop and recreate untrusted web preview

The architecture §7.2 required a stop/rebuild entry. The existing component exposed reload only. `src/web/web-preview.tsx` now exposes stop, unloads the iframe, closes its capability port synchronously and shows an honest stopped state. Restart creates a new nonce and iframe; existing persisted project data is not removed. Project/version changes remount the component. Already dispatched saves can still complete; stopping is not transaction cancellation or CPU/memory containment.

Actual built-in browser acceptance used `scripts/preview-stop-fixture.ts`, the production WebPreview component, and the existing restricted preview shell at4312. The fixture is explicitly non-AI and uses only process-memory JSON data, not the production persistence backend. From allowed `http://localhost:4311`, saved `preview-saved-sentinel`, stopped preview and observed iframe count0, restarted and observed count1 with the same saved value, then reloaded and observed a third nonce and retained value. The initial attempt from127.0.0.1:4311 was rejected by the shell's frame-ancestors policy; used the already-allowed localhost origin rather than weakening CSP. The fixture process was stopped after verification. This proves component lifecycle/data bridge behavior for the fixture, not real generated app behavior, durable backend integration, public deployment or arbitrary malicious-code containment.

The added SSR regression checks visible stop/reload controls and unchanged sandbox=allow-scripts (no allow-same-origin). Existing bridge tests cover stale port disposal. Exact visual/browser gate remains separate from that SSR assertion.


## 2026-12-05 — sanitized source package and clean reproduction

Added `npm run package:source` and two regression tests. The source allowlist excludes runtime data, uploads, credentials and private research independently of Git ignore rules; recognized secret patterns fail closed, with four exact path-scoped non-production fixture exceptions recorded for review. Symbolic links, binary NUL files and size overages are refused. The manifest records hashes and an excluded-entry count, not private excluded filenames. This is a heuristic aid, not a comprehensive privacy audit or authorization to publish.

Windows build and75 tests passed,0 failures/skips (`.data/source-handoff-build.log`, `.data/source-handoff-regression.log`). A97-source-file ZIP (archive SHA256 `72f954a2f3329fb32a430babc24afb388a4b94f07f153f4d4681df644e273240`) was extracted to a new directory and every manifest file hash/size verified. No `.env`, runtime-data or private-research entries were present. Fresh `npm ci` installed235 packages without reusing the original `node_modules`; build and all75 tests passed,0 failures/skips (`.data/source-clean-install.log`, `.data/source-clean-build.log`, `.data/source-clean-tests.log`). Vite emitted the existing nonfatal upstream Zod comment-annotation warning.

This verification paragraph was added after that tested archive; regenerate for the latest documentation. No code was changed after clean reproduction. No commit, remote push, real-provider call or public deployment was performed. Genuine generated-app behavior, browser/Office quality and public-source/deployment acceptance remain separate gates. See [source-handoff.md](source-handoff.md).


## 2026-12-05 — rebuilt current-source Linux candidate

The previously blocked image build now succeeded with `public.ecr.aws/docker/library/node:24-bookworm-slim` (resolved base digest `sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f`). Candidate tag `forma-candidate-check:20261205`, image config ID `sha256:40e73a0bf6f2c61a2686461178913c3b04d9b37023d9847a37e147db55165647`. Docker performed its own npm ci and TypeScript/Vite build.84 current code/test/script/build-config files were individually SHA256-compared against bytes inside that image; all matched, runtime UID1000. Documentation edits after the image build are not represented in the image.

The rebuilt image passed all75 tests,0 failures/skips, with `NODE_ENV=test` and Docker network disabled. The existing opt-in parser verifier also passed against this exact image: actual UID/capabilities/read-only/tmpfs/no-business-credentials/egress checks plus authenticated real MD/PNG/DOCX/PPTX parsing and corrupt-image rejection. Logs: `.data/candidate-image-build.log`, `.data/candidate-image-tests.log`, `.data/candidate-image-parser.log`, `.data/candidate-image-source-hashes.log`. Task-created parser verifier resources were cleaned up; no unrelated services were changed.

**This is a local candidate, not a deployable accepted release:** VITE_PREVIEW_ORIGIN was deliberately `https://preview.example.invalid`. It must be rebuilt with the authorized real HTTPS preview origin before deployment. No complete production topology, live provider request, public user journey or public source repository is proved by this check. Missing authorized model/rates and hosting/repository configuration remain external release prerequisites.


## 2026-12-05 — current real-provider and user-workflow evidence

Current Windows build and all80 automated tests pass (0 failed/skipped). This supersedes older test counts, not the scope restrictions of those tests. Separate opt-in local real-provider acceptance completed five requests for web creation/two edits, document-grounded slides/title edit and pinned export. A second image/document acceptance completed two requests: the provider read a distinctive label from a synthetic raster, used the selected image ID, retained image/table/notes during a title-only edit and exported a four-slide editable PPTX. No account keys, cookies or original personal documents are included in source.

Browser-owned actual task board: add two tasks, complete/filter, add search through AI edit, add task editing through a second AI edit, save/reload retained both content and completion. Real network and malformed-JSON failures retained the last usable version; retries were explicit. Delete and edit-cancel controls were not included in this manual acceptance. Desktop and390px viewport inspected; this is not a full accessibility audit.

A separate browser-owned actual four-slide deck passed thumbnail selection, playback from current page, ArrowRight/End/Escape, exit page synchronization, pinned export and actual browser download. At that check the browser console error list was empty. Local model configuration is not a public deployment claim.

Actual installed Microsoft PowerPoint (reported COM version12.0) opened the image-grounded export, rendered all four pages, retained the image, table text and speaker notes; native title text was edited in a copy, saved and reopened. All four rendered pages were visually inspected: no clipping/overlap observed on this sample, but layout remains a basic report style, not multi-template professional-quality certification. The first Office edit-check assertion used a wildcard containing brackets and failed despite the saved marker; literal substring inspection verified persistence without regenerating the artifact.

Quality issue found in the earlier real deck: model added Monday/Tuesday scheduling and a trend-like retention claim unsupported by source. Generation instructions now forbid inventing dates/owners/trends and distinguish suggestions from facts. New schema checks reject image IDs outside image layout, image layout without a resource, and invisible secondary-column content. Tests first failed on the old contract, then passed. Prompt wording is not a semantic correctness guarantee; human source review remains required. The newer image-grounded deck preserved priorities without dates and labeled an added follow-up action as a suggestion.

Friendly transport/timeout and malformed JSON errors now preserve old versions and explain manual recovery. There is no silent JSON extraction, safety relaxation or automatic potentially paid replay.

Remaining release gates: all-format/multi-theme/dense content acceptance; runtime sandbox adversity; current source clean/Linux reproduction; actual distinct HTTPS deployment with durable storage/private parser; independent public visitor; reviewed public source linked to the deployed revision. Local monetary reservation is explicitly disabled at the operator's request, not silently replaced with a large cap; production cost/abuse configuration must still be stated explicitly.

### Current clean-source, Linux and five-format follow-up

A further real-provider request selected JPEG, WebP, PDF, DOCX and PPTX together. Both raster labels, all document markers and a source PPTX speaker-note marker reached the generated five-page deck. Installed PowerPoint opened and rendered all five pages; every rendered page was visually inspected without observed clipping on this small synthetic sample. Earlier PNG/Markdown acceptance is separate; this is not arbitrary-file or professional-design certification.

A sanitized 101-file source archive was manifest/hash-verified and extracted to a fresh directory. A new npm ci, TypeScript/Vite build and all80 tests passed without reusing node_modules. A Linux image built from those extracted bytes performed its own install/build and passed all80 tests with test networking disabled. The hardened private parser verifier passed against that same image. Post-test documentation updates are not represented in that archive/image; regenerate before publication. The preview build origin is a deliberate invalid placeholder, not a deployable release configuration.

These checks supersede the earlier clean-source/Linux pending items. Remaining gates include TXT real-model input, representative bilingual/dense/all-theme output, broader interactive/adversarial checks, same-artifact browser/Office parity, actual HTTPS production deployment, public source publication and independent visitor acceptance.

### TXT, themes and semantic/Office follow-up

The first six-page TXT sample passed format checks but **failed content acceptance**: it added an incorrect English currency conversion beside the correct source amount. That failed sample is retained. Prompt policy now preserves numeric units and forbids unsolicited conversions; a source-contract regression first failed, then passed. This is guidance, not an automatic numeric-fact checker. A separate new TXT sample and two theme-only modifications passed exact slide/ID/layout/notes preservation; all three six-page exports opened/rendered in PowerPoint and all18 rendered pages were inspected without observed clipping. English titles/labels are present, but body translation and redundant wording remain weak. This is not polished bilingual or professional-output acceptance.

The actual browser-downloaded four-page paper-theme deck opened/rendered in PowerPoint. Page2 was compared with playback of the same pinned version: title, metrics, page number, theme and layout corresponded; font metrics differ. An earlier editor screenshot had its slide title above the scrolled viewport, not missing from the artifact.

Real task-board edit-cancel, preview stop and restart retained existing text/data. History and cancellation of the restore confirmation were checked, but actual browser restore was not confirmed and is not counted as passed. Delete remains untested manually. Added deterministic 1/12-page, all-theme visible text/bounds, 13-page rejection and oversized title/body/table fail-without-truncation checks. Latest full suite:83 tests. Earlier80-test clean/Linux snapshot does not cover these later code edits; see subsequent reproduction evidence if available.

### Storage-failure visibility and current reproduction

A real generated task board caught and ignored rejected storage promises. The host bridge now reports rejected reads/writes in the workbench even if generated code suppresses its own error. Messages never claim an unsaved change was saved; disposed previews cannot surface late errors into the next version. Reporting shares the bounded runtime-warning budget. Two deterministic regression cases were added (failure first reproduced, then passed). Generation instructions additionally request visible read/write failures and no empty-data overwrite after a failed read. This instruction is not a guarantee that every generated app handles offline writes correctly; no offline queue or automatic replay was added.

Full local build and all85 tests pass (`.data/final-storage-{build,tests}.log`, private evidence). The preceding102-file sanitized source archive, clean Windows install/build/83-test run, Linux network-disabled83-test run and hardened-parser verification passed; these predate this storage-warning change. The final sanitized candidate must be reproduced again before publication. Browser code/preview switching retained the same V3 task data; the temporary viewport override was reset. No current browser network-fault injection is claimed for the new warning.


### Latest boot-state and bilingual sample follow-up (2026-12-05)

The current Windows TypeScript/Vite build and all89 automated tests pass, with zero failures/skips. Initial workspace loading no longer renders an empty-project or unconfigured-model claim before the session/config/project snapshot completes. Failures show an explicit reconnect action. Three deterministic boot tests cover truthful loading/error output, awaiting the requested project and a fresh lookup on explicit retry. Built-in-browser reload showed loading followed by the existing V3 task board with its two saved tasks. Actual network-failure/reconnect UI has not yet been exercised.

A model instruction previously limited bilingual translation to labels. It now requests translation of the requested titles and body while retaining original numbers/units; a contract regression covers this wording. One separate longer real bilingual request failed with potential text overflow and was retained, not silently retried. A new compact six-page paper-theme request and a targeted page-three bullet edit with forest theme succeeded (two real requests, not three themes). Exact slide-object comparison, after accounting for that one intended body change, retained all other slide fields, IDs, notes and layouts. Both editable PPTX packages passed checks; installed PowerPoint opened/rendered all12 pages, which were visually inspected without observed clipping.

These are representative samples, not arbitrary-input semantic verification or professional slide-design acceptance. The risk wording lost a mobile-loading qualifier, the final page exceeded the requested three-bullet maximum, and the visual design is a sparse, uniform report. Native edit/save/reopen was checked on an earlier image-grounded sample, not repeated on these latest exports. Public deployment, independent visitor testing and reviewed source publication remain outstanding. The prior85-test clean-source and mounted-Linux results do not cover these latest changes; see any subsequent reproduction record for the current snapshot.


### Current 104-file snapshot reproduction (2026-12-05)

The source snapshot containing the boot and bilingual fixes was allowlist/heuristic-scanned, manifest/hash-verified and extracted to a fresh Windows directory (104 files; archive SHA256 f39e14c450f6785b9753742c656bd3670cfd4b02179828ba384ad97a39734e06). Independent npm ci, TypeScript/Vite build and all89 tests passed, zero failures/skips. README test-count and this evidence-only update were made after that archive; implementation bytes are unchanged, and the archive is not described as a final published revision.

Linux verification reused the previously independently installed QA image after byte-for-byte lockfile comparison, mounted current src/tests read-only and disabled test networking. All89 tests passed with NODE_ENV=test and test-concurrency=1. This is mounted-source testing, not a newly built current candidate image. Two preceding attempts are retained as failures: the first inherited production NODE_ENV and rejected absent budget configuration; the second used test mode with a read-only root and parallel tests but a process crashed in V8 with jit_page.has_value(). The precise crash cause is unproven; serial success is not a concurrent Linux stress pass. No production guards were relaxed. Public deployment, actual TLS topology and independent visitor acceptance still have not passed.

## 2026-12-05 — official DeepSeek Harness integration

The production worker now executes official `@deepseek-ai/dsh-sdk-client@0.2.2-rc.5`, not the historical fixed workflow. The DSH subprocess owns model/tool iteration; the product exposes only `submit_artifact`. The host retains attachment preparation, validation, paid-call dispatch ledger, lease fencing, immutable versions and export. See `docs/deepseek-harness.md` for boundaries.

Latest automated suite: 105 passed, 0 failed, 0 skipped (`.data/dsh-research/full-suite.log`). Final TypeScript/Vite production build passed after the retry-policy change. `npm audit --registry=https://registry.npmjs.org --audit-level=low` reports 0 vulnerabilities. The configured mirror's audit endpoint returned HTTP405; it is not used as evidence of a clean audit.

Real-provider run `.data/live-acceptance/2026-12-05T10-40-49-443Z-8281827b/report.json` records `api_checks_passed_manual_acceptance_required`: web creation + two edits, uploaded-document-grounded slides + title edit, immutable/pinned export, four-slide editable-text PPTX package and one fresh-session API isolation check. These are API/package checks, not new browser interaction, visual or Office acceptance.

The preceding real run `.data/live-acceptance/2026-12-05T10-35-38-165Z-f256868e/` failed on the second web edit at the 12000-token output ceiling. Its old version was retained and no uncertain paid call was replayed. Compact-output instructions and an explicit truncation error were added before the separate successful acceptance run. One successful sample does not establish unrestricted generation reliability.

Remaining gates: latest DSH-generated browser behavior/refresh/visuals; latest PPTX native Office open/edit/save; isolated public runtime and hosting; fresh visitor; current clean-source reproduction and public repository. Earlier browser, Office and clean-source evidence does not automatically apply to this engine change. Local DSH processes share the host OS identity, despite restricted model-visible tools. Private DSH task/session data has no automatic retention policy yet and must not be published.

## 2026-12-05 — DSH browser and native Office acceptance

Built-in browser, browser-owned project `1b95d236-ef93-4472-926f-8b299dbd15f9`: a real DSH run created an empty Chinese reading list; two further real runs added search and then editing. Shift+Enter inserted a newline without submission; Enter submitted and cleared the composer. Actual controls added two books, marked one read (unread count1), and filtered read books. Searching 深度 showed only 深度工作. Both books and their states survived each generated version and reload. Edit/cancel discarded a draft; edit/save persisted 深度工作·修订版 across reload. Version history restored the initial code (search/edit absent) while retaining current business data, then restored latest code (search/edit present). Desktop and narrow preview screenshots were inspected: readable, no observed overlap in the visible sample; narrow content scrolls. Final captured browser error list was empty. Delete was not exercised. Refresh recovered a finished task; this fast sample does not prove observing an active task survive a mid-call refresh.

Latest CLI DSH export `2026-12-05T10-40-49-443Z-8281827b/edited-deck.pptx` opened in installed Microsoft PowerPoint and rendered all four slides. All four native renderings were inspected: no observed text clipping or overlap, correct source numbers and stated risk/priorities. Visual style is a sparse report template, not a professional multi-template quality claim. A copy's native title text was changed, saved as PPTX, reopened, and the exact edit marker verified. Evidence: private `.data/dsh-office-acceptance/report.json`, `edit-report.json` and `slide-{1..4}.jpg`. The original generated file was not edited. This does not establish browser/Office visual parity or independent public acceptance.

Follow-up regression: explicit cancellation while the real official DSH subprocess consumes a deliberately unfinished fixture provider stream closes that upstream connection, rejects the task, reserves exactly one dispatch and writes no candidate. Final full suite:106 passed,0 failed,0 skipped (`.data/dsh-research/full-suite-current.log`); build passed. The local service was restarted after confirming no active DSH child, loading the explicit provider retryPolicy maxRetries0 in addition to disabled retry plugin. This fixture regression does not assert an OS-level container boundary.

## 2026-12-05 — DSH browser export and portable runtime follow-up

The built-in browser created a new four-slide paper-theme presentation using the real DSH worker, then changed only page3's title to “风险与执行顺序”. Playback keys and pinned-version PPTX download were exercised. Installed Microsoft PowerPoint opened the browser-downloaded `presentation-806e4890.pptx`; all four native rendered pages were visually inspected without observed clipping or overlap. Page2 retains42万元,120家 and87%; page3 retains the requested title, and slide notes are present. The report remains visually sparse and includes evaluation-oriented wording: this is not professional slide-design acceptance. This browser export did not receive a separate native-edit/save/reopen test. Private evidence is `.data/dsh-browser-office/report.json` and four JPGs.

After the local backend restart, browser reload recovered the reading-list project's two books, edited title and read state, and the presentation's saved table. This tests completed-project recovery, not an active paid generation surviving service restart.

A clean119-file source extraction initially passed105/106 tests: the standalone DSH SDK test wrongly assumed a pre-existing `.data` directory. It now allocates and safely cleans an OS temporary directory. The preceding archive is not a passing clean-source release.

A fresh DSH Linux image built successfully, but a read-only/noexec-temp container test exposed a native-loader cache incompatibility. Linux DSH child environments now force direct loading of pinned native bindings from node_modules (`NARB_DISABLE_NATIVE_CACHE=1`) rather than executing a cache copy in `/tmp`. This changes neither tool permissions nor provider retry policy. With current source/tests/scripts mounted read-only in that independently installed image, network disabled, non-root user, read-only root and noexec temporary storage, all106 tests passed serially, zero failed/skipped (`.data/dsh-research/linux-all-fixed.log`). This is current mounted-source verification, not proof that the previously built image already contains the fix, nor a public/per-job container isolation claim.

### Fixed candidate reproduction outcome

The corrected119-file archive SHA256 `e3c6131607b3b244e70bab3c62b0862ddb0b3691fd7e852fa2fefe2b4a0455ce` was manifest/hash-verified and extracted into a new directory. An independent official-registry npm ci completed (0 vulnerabilities), followed by TypeScript/Vite build and106 tests, zero failed/skipped. Logs: `.data/dsh-research/source-fixed-{install,build,tests}.log`.

The updated candidate image `forma-dsh-qa:20261205-fixed` was then rebuilt with the fix included. Its own image source, without host source mounts, passed all106 tests as non-root with read-only root, noexec temporary storage, external networking disabled and serial test execution (`.data/dsh-research/linux-image-fixed-tests.log`). This supersedes mounted-source-only scope for this candidate, not public deployment or production isolation acceptance.

README consolidation, the architecture acceptance matrix and this evidence note were written after that119-file archive/image. They are documentation-only follow-ups; any later source package is a distinct hash and must not be described as the exact already-extracted archive.


## 2026-12-05 — Visual-v3 layout, actual exports and Linux WASM investigation

The shared slide layout was revised without replacing the artifact schema: cover/support panel hierarchy, separate bullet/number rows, semantic two-column panels, clearer table header/alternating rows, image panel and restrained footers. HTML preview and editable PPTX consume the same geometry/colors and line-height1.35. The exporter identifier is now pptx-v3: new requests do not reuse v2 cache bytes, while completed old downloads retain their original bytes. Tests cover this upgrade and seven layouts across three themes, text retention, in-canvas bounds, text-box overlap and browser/PPTX geometry. Text capacity is still bounded and may reject long content; this is not arbitrary-content visual acceptance.

A new real DSH project generated a four-page Chinese report. Its browser-downloaded PPTX was opened in installed PowerPoint and all four rendered pages inspected: no observed clipping/overlap in this sample, with the requested42万元/120家/87% and synthetic-data disclaimer in notes. The first generation incorrectly grouped both risks and actions in one column and used a redundant caveat as the other column. Prompt guidance was tightened to separate visible content from production instructions and preserve explicitly requested disclaimers. A real targeted AI edit then placed risk and actions in the requested columns. Pages1/2/4, all slide IDs and the theme were unchanged. Browser playback and the edited native page3 were inspected; a separate copy's native title was edited, saved and reopened successfully. The original download remained untouched. Evidence is private: visual-v3-office and visual-v3-edited-office reports/images. This is bounded local acceptance, not independent public-visitor validation or universal professional slide quality. Normal workspace preview can require vertical scrolling at smaller heights; playback shows the whole slide.

Current Windows build passed and all112 tests passed, zero failed/skipped (visual-v3-build-final.log, visual-v3-all-tests-final.log).

The visual-v3 candidate image built successfully with its own source. Two full Linux runs failed in the budget-test worker with V8 native WASM JIT assertions (jit_page.has_value / UnregisterAllocation); the focused budget test passed. The identical image, non-root user, disabled external network, read-only root and noexec temp mounts then passed all112 tests twice using Node --wasm-num-compilation-tasks=1 and --test-concurrency=1. Logs: visual-v3-linux-tests.log, visual-v3-linux-tests-recheck.log, visual-v3-linux-budget-recheck.log, visual-v3-linux-wasm-serial.log and visual-v3-linux-wasm-serial-repeat.log. No security mount was relaxed. This narrows the failure to the WASM runtime path but does not establish an upstream root cause or make the unmodified default test invocation pass. Production requires real PostgreSQL and does not use embedded PGlite.

Reproduction command for this candidate (Docker flag syntax shown for a POSIX shell):

```sh
docker run --rm --network none --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=512m \
  --tmpfs /app/.data:rw,noexec,nosuid,size=256m,uid=1000,gid=1000 \
  -e NODE_ENV=test --entrypoint node forma-dsh-qa:20261205-visual-v3 \
  --wasm-num-compilation-tasks=1 --import tsx --test --test-concurrency=1 \
  'tests/*.test.ts' 'tests/*.test.tsx'
```

The image predates these documentation-only updates. Earlier119/120-file archives do not contain visual-v3 implementation changes and must not be presented as current delivery packages. No public deployment or source publication was performed.

### Visual-v3 clean-source reproduction

The121-file visual-v3 archive SHA256 fdda0023713602950820d263d839c54ab312975689ef75a10f9e61c80a224c26 was verified against every manifest hash and extracted to a fresh directory outside the checkout. Official-registry npm ci installed852 packages (audit reported0 vulnerabilities), TypeScript/Vite build passed, and the normal Windows npm test passed112 tests with zero failed/skipped. Private logs: visual-v3-source-{install,build,tests}.log and visual-v3-source-verification.json. This paragraph and the architecture matrix are documentation-only follow-ups; subsequent package hashes differ and require manifest/delta verification. This is not a public source revision or deployment acceptance.


## 2026-12-05 — Disposable DSH task data

The workflow now removes its own private task directory only after SDK close confirms process exit, on success, provider failure, invalid submission and cancellation. Gateway/setup failure before child launch is inside the cleanup boundary. Run directory creation resolves the intended root and cleanup rejects non-direct children, unknown names, symlink/junction roots or targets. No historical scanning was added. If child exit is unconfirmed, deletion is skipped with a bounded operator message; abrupt host death and deletion failure can still leave private context. This is filesystem removal, not secure erasure, provider-data deletion or per-job OS isolation. DB billing markers and committed versions remain intact.

Tests exercise correction/success, three terminal provider/output failures, actual official-subprocess stream cancellation (directory present during execution and absent after exit), idempotent removal, sibling preservation, traversal and junction/symlink denial. Current build and Windows114 tests passed (dsh-cleanup-build-final.log, dsh-cleanup-full-final.log). The newly built image forma-dsh-qa:20261205-cleanup, using its own source, passed114 tests as non-root/read-only/noexec/network-none with --wasm-num-compilation-tasks=1 (dsh-cleanup-linux-tests.log). The running local demo processes have not been restarted by this change; their loaded backend code predates this cleanup patch. Fresh archive reproduction and source publication remain distinct gates.

### Cleanup candidate clean reproduction

The123-file cleanup implementation archive SHA256 7b82456e6b48c5081564f5bf84d334876b49ba8ba3372a16ab931a3d9f18920a was manifest-verified and extracted to a new directory. Official-registry npm ci, build and normal Windows npm test passed114 tests, zero failed/skipped. Logs: dsh-cleanup-source-{install,build,tests}.log. Subsequent README/Harness/verification documentation clarifies temporary cleanup versus crash leftovers; it is not a new implementation or a separate real-provider run. Any later archive requires manifest/delta verification.


## 2026-12-05 — Explicit slide navigation viewport

At the normal 1280x720 built-in browser viewport, the slides area had clientHeight514/scrollHeight616. Clicking a bottom thumbnail retained scrollTop101.6 and clipped the new slide title. Explicit thumbnail/previous/next navigation now resets only the preview area's vertical position, including reselecting the current page; passive rendering has no scroll-reset effect. Playback exit restores its originating control with preventScroll and applies the selected page without moving the viewport away from the top. No project content or export format changed.

Browser acceptance on the existing real four-page deck verified thumbnail/reselect/previous navigation and Right/Escape playback return: scrollTop0, correct page4, focus on the playback entry, no captured console errors. The helper test covers vertical reset, unchanged horizontal position, repeat selection and absent viewport; it is not a full DOM integration test. Windows build and115 tests passed (slide-navigation-{build,tests}.log). Newly built forma-dsh-qa:20261205-navigation passed its own115 tests without source mounts under non-root/read-only/noexec/network-none and bounded WASM compilation (slide-navigation-linux-tests.log). The rebuilt frontend was loaded in the browser; existing backend processes were not restarted and still predate the task-directory cleanup patch. Public deployment, independent public visitor testing and source publication remain outstanding.
