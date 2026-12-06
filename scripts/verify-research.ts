import { runDeepResearch } from "../src/research.js";

const question =
  process.argv.slice(2).join(" ").trim() ||
  "OpenAI Codex official documentation";
const result = await runDeepResearch(question, {
  maxSources: 4,
  maxQueries: 3,
  timeoutMs: 45_000,
});
console.log(
  JSON.stringify(
    {
      status: result.status,
      provider: result.provider,
      queries: result.queries,
      stats: result.stats,
      warnings: result.warnings,
      sources: result.sources.map((source) => ({
        id: source.id,
        title: source.title,
        url: source.url,
        fetched: source.fetched,
        evidence: source.evidence,
      })),
    },
    null,
    2,
  ),
);
