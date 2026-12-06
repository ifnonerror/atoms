# Architecture acceptance matrix

This is an implementation/evidence map, not an assertion that the release is accepted.
The product supports browser-side applications and structured presentations; no arbitrary
server execution, package installation, video, MCP or team mode is promised.

| Contract | Implementation | Evidence / remaining boundary |
|---|---|---|
| Anonymous private workspace | `src/server.ts`, `src/db.ts`, `src/public-dto.ts` | Ownership/expiry/CSRF tests; public independent-visitor check outstanding |
| Official DeepSeek Agent loop | `src/dsh/workflow.ts`, `profile.ts`, `workspace-plugin.ts` | Official subprocess + real provider samples; workspace files/install/build/submit tools are host-defined |
| Safe model credential routing | `src/dsh/gateway.ts`, `budget.ts`, `sandbox-runtime.ts` | Temporary broker token, locked model/output settings, no model-call count cap; Agent commands run in non-root Docker container with no network/read-only root/resource limits |
| Durable runs / recoverable state | `src/jobs.ts`, `src/db.ts`, `src/web/api.ts` | Lease/fencing/interruption/idempotency tests, persisted events; no resumption of provider's internal reasoning |
| Current-version iteration | `src/dsh/sandbox-web.ts`, `sandbox-pptx.ts`, `model-context.ts` | Web and native PPTX are based on the current stored version; failed/no-op revisions preserve the prior version |
| Immutable versions / restore | `src/jobs.ts`, API restore routes | Revision/ABA/conflict checks; browser restore retained current business JSON |
| Attachment preparation | `src/attachments.ts`, `src/attachment-context.ts`, parser modules | Image/text/PDF/Office parser and ownership tests; earlier live samples; final deployed topology still needs acceptance |
| Web validation / isolation | `browser-check.ts`, `preview.ts`, web bridge | Real Chromium form/reload/game checks, screenshots, CSP/channel tests and separate-origin preview; iframe itself is not CPU/memory isolation |
| Generated-app data | project_data API + browser bridge | Real books/read/edit data survived edits, reload and code restore; no cross-device recovery |
| Slides / themes / playback | `src/schema.ts`, `src/layout.ts`, web renderer, native PPTX pipeline | Inline field edits, selected-content AI scopes, playback tests and real direct `python-pptx` generation; render and geometry evidence does not equal universal design acceptance |
| Editable version-pinned PPTX | `sandbox-pptx.ts`, `native-pptx.ts`, exporter | Real 3-page Agent-generated PPTX, direct field edit, bounded geometry/text validation, export and reopen; arbitrary font fidelity not guaranteed |
| Temporary DSH sessions | `src/dsh/run-directory.ts`, workflow finally | Success/failure/cancel cleanup after confirmed exit; direct-child/redirect checks; historical crash leftovers require operator review |
| Production data adapters | `src/db.ts`, `src/store.ts` | Local real PostgreSQL + S3-compatible restart tests; not target-cloud/TLS verification |
| Isolated parser | `src/parser-server.ts`, `compose.yaml` | Actual private-container acceptance; target deployment outstanding |
| Clean reproducible source | `scripts/package-source.ts`, lockfile, Dockerfiles | Current full suite:133 pass / 0 fail, including real Chromium checks; Linux/sandbox image reproduction still required for final handoff |
| Public delivery | deployment + GitHub source | **Not done**: no deployed HTTPS URL or published source revision |

## Remaining release decisions / gates

- Authorized hosting, database, object storage, DNS/TLS and repository identity/authentication.
- Explicit public cost/abuse policy; local disabled monetary mode is not a safe default.
- Review Docker daemon exposure, image supply chain, host hardening, disk quota and crash cleanup; Docker command isolation is not a microVM.
- Operational ownership of crash/termination-failure session leftovers and confidential-data retention beyond temporary DSH sessions.
- Professional-quality content/visual samples and an independent visitor workflow on the final public link.

Automated checks report only checks actually executed. Schema/JS/layout success does not
mean functional, visual or factual acceptance. See [verification](verification.md) for
bounded evidence and failed attempts; implementation existence is not a release gate pass.
