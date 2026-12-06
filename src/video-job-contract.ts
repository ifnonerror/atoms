/** Future integration contract only: not registered in project kinds or exposed by UI/API. */
export interface VideoJobRequest {
  projectId: string;
  runId: string;
  idempotencyKey: string;
  prompt: string;
  /** Server-authorized private asset handles, never arbitrary fetch URLs. */
  assetIds: readonly string[];
}
export type VideoJobState =
  | { status: "queued" | "running"; providerJobId: string }
  | {
      status: "succeeded";
      providerJobId: string;
      artifactHandle: string;
      mime: "video/mp4" | "video/webm";
    }
  | { status: "failed" | "cancelled"; providerJobId: string; error: string };
export interface VideoJobAdapter {
  readonly id: string;
  submit(input: VideoJobRequest, signal: AbortSignal): Promise<VideoJobState>;
  status(providerJobId: string, signal: AbortSignal): Promise<VideoJobState>;
  cancel?(providerJobId: string, signal: AbortSignal): Promise<VideoJobState>;
}
// Callback implementations, if added, must verify signatures and persist event IDs for
// deduplication before state mutation. This interface intentionally provides no provider.
