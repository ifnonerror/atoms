import { z } from "zod";
import type { Validation } from "./schema.js";
const Check = z.object({
  scope: z.string().min(1),
  status: z.enum(["passed", "failed", "not_run"]),
  detail: z.string().min(1),
});
/** Records only observed checker output. Version identity and time are server-owned. */
export function bindValidationReport(
  checks: unknown,
  versionId: string,
  time = new Date().toISOString(),
) {
  const entries = z.array(Check).parse(checks);
  if (new Set(entries.map((c) => c.scope)).size !== entries.length)
    throw Error("检查记录 scope 重复");
  z.string().uuid().parse(versionId);
  z.iso.datetime().parse(time);
  return entries.map((c) => ({
    ...c,
    versionId,
    time,
    evidence:
      c.status === "not_run"
        ? null
        : {
            kind: "deterministic-check" as const,
            checker: c.scope,
            result: c.detail,
          },
  }));
}
export type VersionValidation = Validation & {
  versionId: string;
  time: string;
  evidence: {
    kind: "deterministic-check";
    checker: string;
    result: string;
  } | null;
};
