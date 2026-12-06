import { query } from "./db.js";
import type { ResearchResult } from "./research.js";

export async function saveResearchReport(
  projectId: string,
  runId: string,
  result: ResearchResult,
) {
  await query(
    `INSERT INTO research_reports(id,project_id,run_id,question,status,provider,queries,sources,warnings,stats)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT(run_id) DO UPDATE SET question=excluded.question,status=excluded.status,
       provider=excluded.provider,queries=excluded.queries,sources=excluded.sources,
       warnings=excluded.warnings,stats=excluded.stats,updated_at=now()`,
    [
      result.id,
      projectId,
      runId,
      result.question,
      result.status,
      result.provider,
      JSON.stringify(result.queries),
      JSON.stringify(result.sources),
      JSON.stringify(result.warnings),
      JSON.stringify(result.stats),
    ],
  );
}

export async function latestResearchReport(projectId: string) {
  const row = (
    await query(
      `SELECT id,project_id,run_id,version_id,question,status,provider,queries,
              sources,warnings,stats,created_at,updated_at
       FROM research_reports WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [projectId],
    )
  ).rows[0];
  return row || null;
}

export async function bindResearchToVersion(runId: string, versionId: string) {
  await query(
    "UPDATE research_reports SET version_id=$2,updated_at=now() WHERE run_id=$1",
    [runId, versionId],
  );
}
