/** Public export DTO. Sequence values remain decimal strings (no JS precision loss). */
export interface ExportJob {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  version_id: string;
  error: string | null;
  warnings?: readonly string[];
  request_seq: string;
  revision: number;
  created_at: string;
}
/** Merge delayed snapshots/polls/POST responses without regressing or hiding another tab's request. */
export function mergeExportJob(
  current: ExportJob | null,
  incoming: ExportJob | null,
): ExportJob | null {
  if (!incoming) return current;
  if (!current) return incoming;
  const a = BigInt(current.request_seq),
    b = BigInt(incoming.request_seq);
  if (a !== b) return b > a ? incoming : current;
  if (current.id === incoming.id)
    return incoming.revision > current.revision ? incoming : current;
  // Pre-migration exports have sequence 0; mirror the server's deterministic ordering.
  const compare =
    incoming.created_at.localeCompare(current.created_at) ||
    incoming.id.localeCompare(current.id);
  return compare > 0 ? incoming : current;
}
