import { tx } from "../db.js";
import {
  budgetConfig,
  modelMaxOutput,
  monetaryBudgetEnabled,
  requestCeiling,
} from "../budget-config.js";
/** A per-request ledger, not an agent loop: DSH owns the loop. Shared fencing and caps remain host policy. */
export async function reserveAgentCall(
  run: { id: string; claim: string },
  ordinal: number,
  model: string,
  inputTokens: number,
) {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1)
    throw Error("Agent 调用序号无效");
  const metered = monetaryBudgetEnabled();
  const config = metered ? budgetConfig() : null;
  const amount = config ? requestCeiling(inputTokens, config) : 0n;
  if (config && amount > config.perRequest)
    throw Error("本次生成预计费用超过单次上限");
  await tx(async (q) => {
    await q("SELECT id FROM quota_guard WHERE id=1 FOR UPDATE");
    const live = (
      await q(
        "SELECT id FROM runs WHERE id=$1 AND claim=$2 AND status='running' AND lease_until>now()",
        [run.id, run.claim],
      )
    ).rows[0];
    if (!live) throw Error("任务执行权已失效，未调用模型");
    if (
      (await q("SELECT run_id FROM model_budget WHERE run_id=$1", [run.id]))
        .rows.length
    )
      throw Error("任务已经使用旧执行层，拒绝再次派发");
    const prior = (
      await q(
        "SELECT ordinal,claim FROM agent_model_calls WHERE run_id=$1 ORDER BY ordinal",
        [run.id],
      )
    ).rows;
    if (
      prior.length !== ordinal - 1 ||
      prior.some((r) => r.claim !== run.claim)
    )
      throw Error("Agent 调用序号重复或执行权失效");
    if (config) {
      const used = BigInt(
        (
          await q(
            "SELECT coalesce(sum(reserved_micros),0)::text total FROM (SELECT reserved_micros FROM model_budget UNION ALL SELECT reserved_micros FROM agent_model_calls) charges",
          )
        ).rows[0].total,
      );
      if (used + amount > config.total)
        throw Error("模型总预算已达上限，未发起生成请求");
    }
    await q(
      "INSERT INTO agent_model_calls(run_id,ordinal,claim,model,input_tokens,max_output_tokens,reserved_micros,input_rate,output_rate) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [
        run.id,
        ordinal,
        run.claim,
        model,
        inputTokens,
        modelMaxOutput(),
        amount.toString(),
        config?.inputRate.toString() || "0",
        config?.outputRate.toString() || "0",
      ],
    );
  });
}
