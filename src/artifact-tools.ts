import { Artifact } from "./schema.js";
import { validateArtifact } from "./validate.js";
import { ToolRegistry } from "./tool-registry.js";
export const artifactTools = new ToolRegistry();
artifactTools.register("artifact.validate", {
  input: Artifact,
  permission: "artifact:validate",
  sideEffect: "none",
  timeoutMs: 15000,
  execute: async (input, context) => {
    context.signal.throwIfAborted();
    const result = await validateArtifact(input);
    context.signal.throwIfAborted();
    return result;
  },
});
export async function checkArtifact(
  value: unknown,
  signal: AbortSignal = new AbortController().signal,
) {
  return (await artifactTools.execute("artifact.validate", value, {
    permissions: new Set(["artifact:validate"]),
    signal,
  })) as Awaited<ReturnType<typeof validateArtifact>>;
}
