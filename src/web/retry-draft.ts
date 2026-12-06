import { ThemeId } from "../themes.js";

/** Only an explicit recovery click links a new submission to a failed run. */
export function retryDraft(
  run: {
    id: string;
    status: string;
    input: {
      prompt: string;
      attachments?: string[];
      themeId?: unknown;
      mode?: "create" | "deep_research";
      research?: {
        enabled: boolean;
        maxSources?: number;
      };
      slideTargets?: {
        target: { slideId: string; field: string };
        quote?: string;
      }[];
    };
  },
  messages: {
    role: string;
    attachment_ids?: string[];
  }[] = [],
) {
  if (!["failed", "interrupted", "conflicted"].includes(run.status))
    throw Error("仅失败、中断或冲突的任务可以恢复重试");
  const theme = ThemeId.safeParse(run.input.themeId);
  const runAttachments = [...(run.input.attachments || [])];
  const fallbackAttachments =
    runAttachments.length > 0
      ? runAttachments
      : [...messages]
          .reverse()
          .find(
            (message) =>
              message.role === "user" &&
              Array.isArray(message.attachment_ids) &&
              message.attachment_ids.length > 0,
          )?.attachment_ids || [];
  return {
    retryOf: run.id,
    prompt: run.input.prompt,
    attachments: [...fallbackAttachments],
    themeId: theme.success ? theme.data : ("" as const),
    slideTargets: structuredClone(run.input.slideTargets || []),
    mode:
      run.input.mode ||
      (run.input.research?.enabled ? "deep_research" : "create"),
    research: structuredClone(run.input.research || null),
  };
}
