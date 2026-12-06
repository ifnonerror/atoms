# Live-provider API acceptance (opt-in, potentially billable)

This script runs against an **already-running workbench**, not directly against a model URL. It never starts a stub, substitutes output, changes the server configuration, or automatically retries a failed generation. It does not by itself establish that the selected server is genuinely connected to a paid provider: verify the exact model and actual request records in that provider's dashboard.

## Before running

1. Configure the server-side Messages integration (count_tokens and prices in default limited mode, or explicitly authorized MODEL_BUDGET_MODE=disabled), exact model and verified pricing using [model-integration.md](model-integration.md). Set provider-side hard spending limits. Restart the existing server deliberately after configuration; do not start a second PGlite process on the same data directory.
2. In limited mode confirm the counter is supported and non-billable. Explicit disabled mode makes no counter request and imposes no application monetary ceiling or model-call count cap. The script can request **five generations**: initial web app, two web edits, attachment-grounded slides, one slide edit. DSH may use as many correction calls as needed within the task deadline; each call uses a durable dispatch marker (and monetary reservation in limited mode). Failures can already be charged; no refund is assumed.
3. A run creates two private projects and uploads one synthetic Markdown report. These remain on the selected server. The script does not delete data or reset budgets. Run only against a server you control or are authorized to test. Anonymous session/project/run quotas must have capacity.
4. Use the workbench origin, e.g. `http://127.0.0.1:4310` locally, or its real public HTTPS origin. External HTTP, URL credentials and paths/query/hash are rejected. Redirects are not followed.

```powershell
$env:LIVE_VERIFY_URL = 'http://127.0.0.1:4310'
$env:LIVE_VERIFY_CONFIRM = '5-agent-runs'
npm run verify:live
Remove-Item Env:LIVE_VERIFY_CONFIRM
Remove-Item Env:LIVE_VERIFY_URL
```

Missing confirmation fails before any network request or evidence directory creation. Missing server model configuration fails before generation; `modelReady` only checks configuration, not connectivity. This command does not configure keys, obtain credits, or bypass account restrictions. Do not paste an API key into chat.

## Evidence and scope

Ignored private evidence is written under `.data/live-acceptance/<timestamp-id>/`:
- `report.json`: attempts, task IDs, project/version lineage, phase outcomes, export SHA256, warnings and explicit **unverified** gates.
- `web-1.json` through `web-3.json`, `slides-1.json`, `slides-2.json`: actual server-returned immutable artifacts.
- `attachment-source.md`, `edited-deck.pptx`.

On partial failure the report retains the pending run ID if received. An observation timeout does not prove that the remote run stopped. Inspect the server before deciding whether to retry; rerunning this command creates new projects and may incur new charges. Earlier successful artifacts are retained. Cookies and API credentials are not persisted. Error bodies and headers are not logged. Treat all artifacts/reports as private; inspect them before any publication.

Passing API checks verifies admitted task completion, parent version linkage, unchanged original snapshots, separately written API data retention, attachment readiness, three numeric source markers in visible slide content, exact title-only slide edit preservation, theme, version-pinned download, editable-text package structure and one fresh-session project access boundary. Numeric marker checks are **not semantic grounding evaluation**. An API-written persistence sentinel is **not proof that the generated app correctly uses projectData**.

Success is deliberately named `api_checks_passed_manual_acceptance_required`, not release-ready. Still required:
- In the actual browser, create/add/complete/delete/edit/filter tasks after both edits and refresh; inspect console/runtime errors and persisted task data.
- Verify desktop and 390px visuals, empty/loading/failure/retry states, sandbox behavior and multiple projects.
- Inspect slide content, thumbnails/playback, notes, clipping and attachment fidelity. Open, edit, save and render the downloaded PPTX in target Office software; compare with the pinned preview.
- Repeat the primary journey as an independent public visitor; verify HTTPS origins and publish a sanitized source repository.

The script's CLI session is separate from your browser session; project IDs are not public share links. For browser acceptance use a browser-owned project and repeat the journey there. Do not weaken anonymous ownership isolation to make CLI-created projects visible.

The harness tests use an explicitly **non-AI mock** to test the script itself, including no automatic retry after terminal failure. Passing those tests is not a live-provider acceptance run.
