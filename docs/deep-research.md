# Deep research

Deep research is a host-controlled evidence phase that runs before artifact
generation. The Agent does not receive arbitrary network access.

The product exposes it as a first-class workflow mode rather than a small
checkbox. `快速创作` and `深度研究` are workspace modes; slides, web apps and
games remain output types. Runs record `mode: "deep_research"` and retain the
legacy `research.enabled` form for older clients.

```text
user question
  -> query planning
  -> search provider
  -> URL safety and redirect checks
  -> bounded page fetch
  -> HTML cleanup and excerpt selection
  -> research_reports persistence
  -> [S1], [S2] evidence context
  -> DSH artifact generation
```

## Search providers

- Local development defaults to `bing-rss`.
- Production must use an authorized provider (`tavily` or `brave`) because the
  Bing RSS response explicitly limits its use.
- Configure `RESEARCH_SEARCH_PROVIDER`, `RESEARCH_SEARCH_API_KEY`, and optionally
  `RESEARCH_SEARCH_URL`.

Only `http` and `https` URLs are accepted. Credentials in URLs, localhost,
private resolved addresses, unsupported content types, oversized responses, and
long redirect chains are rejected.

## Evidence storage

Each completed research phase is stored in `research_reports` with:

- the original question and generated queries;
- source title, URL, domain and publication date;
- fetch time and content hash;
- bounded evidence excerpts;
- warnings when only a search snippet was available;
- the version created from that research.

The project view exposes the latest report in the “研究来源” tab. Search snippets
are labeled as partial evidence; they are not presented as verified full pages.

## Agent context

Research text is injected as untrusted reference data. The generation prompt
requires `[S#]` citations and forbids inventing sources. The host writes the same
record to `research.json` in the task workspace.

If the model ends without submitting a PPTX after a PPT research run, the
deterministic fallback builds a three-page evidence deck instead of dropping the
research context. This fallback preserves source excerpts and source URLs; it is
not presented as a complete analytical synthesis.

## Verification

- `npm test` includes RSS parsing, HTML cleanup, SSRF rejection, evidence
  selection, persistence, panel escaping and research-aware PPTX fallback tests.
- `npm run verify:research -- "<question>"` uses the configured real search
  provider and fetches real public sources without invoking a model.
