/** Allowlisted browser DTOs: never spread DB rows across the trust boundary. */
export function runDto(row: any) {
  return {
    id: row.id,
    project_id: row.project_id,
    base_version: row.base_version,
    base_revision: row.base_revision,
    input: row.input,
    status: row.status,
    stage: row.stage,
    error: row.error,
    result_version: row.result_version,
    retry_of: row.retry_of,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
export function eventDto(row: any) {
  return {
    seq: row.seq,
    type: row.type,
    payload: {
      ...(typeof row.payload?.message === "string"
        ? { message: row.payload.message }
        : {}),
      ...(typeof row.payload?.versionId === "string"
        ? { versionId: row.payload.versionId }
        : {}),
    },
  };
}
export function versionDto(row: any) {
  return {
    id: row.id,
    project_id: row.project_id,
    parent_id: row.parent_id,
    run_id: row.run_id,
    title: row.title,
    checks: row.checks,
    created_at: row.created_at,
  };
}
