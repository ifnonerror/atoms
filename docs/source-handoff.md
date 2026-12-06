# Reviewed source handoff (not publication)

Run `npm run package:source` from the repository root. It writes a ZIP under the ignored `.data/source-handoff/` directory, without staging, committing, pushing, or changing credentials.

## Contents and fail-closed checks

- Only the explicit root configuration files, example environment file, and source text under `src`, `tests`, `scripts`, and `docs` are included. Original uploads, runtime data, local environment files, generated artifacts, dependency trees and private research are excluded regardless of Git ignore state.
- Symbolic links/junctions are rejected. Text files are limited to4MB each and16MB combined; binary NUL content is rejected.
- Heuristics reject recognized private keys, provider/GitHub/AWS tokens, credential-bearing URLs and private preparation links/material. Four exact path-scoped non-production URL fixtures are explicitly documented in the manifest; there is no general bypass flag.
- `SOURCE-MANIFEST.json` records file sizes and SHA256 hashes, a combined content hash, the number (not names) of excluded entries and reviewed fixture exceptions. It explicitly states that release acceptance is outstanding.

This is **not** a comprehensive secret/privacy audit. Review all included files and the manifest before publication. Heuristics cannot recognize every secret, personal detail or confidential sentence; an allowed directory does not make its contents safe automatically. No original assignment or private discussions should be copied into public documentation.

## Reproduce and verify

1. Generate a new package after the final source edits; use the printed ZIP path and archive SHA256.
2. Inspect its entries and manifest and verify every listed file hash. The ZIP does not include `node_modules`, `dist`, `.env` or runtime state.
3. Extract to a fresh directory, run `npm ci`, then `npm run build` and `npm test`. A reused dependency directory is not evidence of a clean install.
4. Review production configuration and genuine-provider/browser/Office acceptance separately. A runnable source archive is neither a public repository nor a deployed app.
5. Publish only reviewed source to the intended repository and link the tested deployment to that source revision. Do not upload this workspace wholesale.

Linux/PGlite reproduction: the visual-v3 candidate required Node `--wasm-num-compilation-tasks=1` for reliable full-suite completion on the tested runtime. Use `node --wasm-num-compilation-tasks=1 --import tsx --test --test-concurrency=1 'tests/*.test.ts' 'tests/*.test.tsx'` rather than silently claiming the default command passed. See the verification log for failed runs and exact container constraints. Windows reproduction uses the normal `npm test`.
