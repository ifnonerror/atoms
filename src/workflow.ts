import type { ArtifactHandler } from "./handlers.js";
import type { ArtifactData } from "./schema.js";
export type WorkflowStage = "researching" | "generating" | "validating";
export type NativePptxArtifact = {
  pptx: Buffer;
  previews: Buffer[];
  backgrounds: Buffer[];
  slideCount: number;
  warnings: string[];
};
export type SandboxWebArtifact = {
  bundle: Buffer;
  files: string[];
  entry: string;
  warnings: string[];
  qaScreenshots?: Buffer[];
};
export interface WorkflowContext {
  handler: ArtifactHandler;
  project: { id: string; kind: string };
  input: Parameters<ArtifactHandler["prepare"]>[1];
  base: ArtifactData | null;
  signal: AbortSignal;
  run: { id: string; claim: string; baseVersion?: string | null };
  transition(stage: WorkflowStage, message: string): Promise<void>;
}
export interface WorkflowStrategy {
  readonly id: string;
  execute(context: WorkflowContext): Promise<
    Awaited<ReturnType<ArtifactHandler["validate"]>> & {
      usage: unknown;
      native?: NativePptxArtifact;
      sandbox?: SandboxWebArtifact;
    }
  >;
}
/** One paid dispatch, deterministic validation, no hidden retry or invented team roles. */
export const fixedWorkflow: WorkflowStrategy = {
  id: "generate-validate-v1",
  async execute(c) {
    c.signal.throwIfAborted();
    const prepared = await c.handler.prepare(
      c.project,
      c.input,
      c.base,
      c.signal,
    );
    c.signal.throwIfAborted();
    await c.transition("generating", "正在调用真实模型生成产物");
    c.signal.throwIfAborted();
    const result = await c.handler.generate(prepared, c.signal, c.run);
    c.signal.throwIfAborted();
    await c.transition("validating", "正在执行结构与基础检查");
    const validated = await c.handler.validate(result.artifact, c.signal);
    c.signal.throwIfAborted();
    return { ...validated, usage: result.usage };
  },
};
