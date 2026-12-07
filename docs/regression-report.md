# Public candidate regression

Date: 2026-12-06

## Scope

- Public workbench and preview HTTPS origins
- Existing saved web application interaction, reload persistence and source access
- Desktop and 390px mobile layouts
- Anonymous visitor isolation
- Provider quota failure and recovery UI
- Deep Research public search/fetch
- Full deterministic and host-side regression suite

## Results

| Gate                                               | Result                                      |
| -------------------------------------------------- | ------------------------------------------- |
| `npm test`                                         | 170 passed, 0 failed, 0 skipped             |
| `npm run build`                                    | passed                                      |
| Public health/workbench/preview, 5 rounds          | 15/15 HTTP 200                              |
| Existing-project browser regression, 3 rounds      | 3/3 passed                                  |
| Generated button interaction                       | changed visibly                             |
| Reload persistence                                 | restored prior click count                  |
| Source text endpoint                               | returned editable `app.js`                  |
| Source ZIP endpoint                                | HTTP 200, 10,130 bytes in the sampled run   |
| Code/checks views                                  | both opened without browser errors          |
| Desktop horizontal overflow                        | 0 px                                        |
| 390px horizontal overflow                          | 0 px                                        |
| Fresh visitor project count                        | 0                                           |
| Foreign project detail                             | rejected                                    |
| Deep Research query `DeepSeek API documentation`   | complete; 8 evidence items                  |
| Provider failure UI                                | HTTP 429 shown, stale busy state absent     |
| Browser console errors in completed web-app checks | none                                        |
| Existing native PPTX export                        | 5 slides, editable text, 34,069 bytes       |
| Native slide previews                              | 5 non-empty PNG renders                     |
| PPTX button download                               | browser download saved and reopened as ZIP  |
| Versioned acceptance report                        | Markdown downloaded and verified in browser |

## Defects found and fixed

1. Provider `HTTP 429` was reduced to a generic “DSH did not submit an
   artifact” message. The loopback broker now retains and exposes a sanitized
   provider diagnostic, and the workflow stores it with the failed run.
2. A terminal failed run could briefly leave the project UI showing
   “任务进行中” and leave the composer disabled. Active state now prefers the
   latest run status and refreshes immediately on terminal SSE events.
3. A failed project with no saved version displayed “✓ 项目已保存”. The header
   now distinguishes running, saved, failed and never-generated states.
4. The public browser harness called the source endpoint without its required
   `path` query. The harness now tests both source text and full ZIP download.
5. The shallow three-color “演示主题” selector was removed from the product
   surface. Uploaded template themes and legacy stored decks remain compatible,
   but the UI no longer presents the presets as a template system.
6. Clicking “导出 PPTX” only created an export job and exposed a small link at
   the bottom of the result area, which appeared unresponsive. A ready native
   export now starts downloading from the same click and shows a short success
   notice. The persistent export-status bar was removed.

## Added extension

The checks view can export a version-pinned Markdown acceptance report. It
combines recorded check results, browser evidence counts, research sources and
PPTX delivery information in one auditable artifact. The report identifies its
version and keeps visual, factual and Office-compatibility limitations explicit.

## Provider state after regression

The supplied Volcengine Ark free quota returned `HTTP 429`. The public
candidate was switched back to the official DeepSeek Messages API rather than
continuing to spend retry attempts against the exhausted quota.

A fresh public generation after the switch succeeded and committed project
`4eb358ef-7e4b-405c-9f11-c98c29e8cc03`, version
`61b9983c-3db7-4dd8-adca-3d4af9abc9ee`, with no browser console errors. The
minimal direct provider check also returned `官方DeepSeek调用成功`. Ark
Responses support remains available for a later quota reset or replacement
key.
