import {
  budgetConfig,
  requestCeiling,
  modelMaxOutput,
} from "./budget-config.js";
import { tx } from "./db.js";
/** Reserve once per run before dispatch. Reservations are deliberately never refunded:
 * a timeout/crash may still have incurred provider charges. All service roles share this ledger.
 */
export async function reserveModelBudget(
  run: { id: string; claim: string },
  inputTokens: number,
  model: string,
) {
  const config = budgetConfig();
  const amount = requestCeiling(inputTokens, config);
  if (amount > config.perRequest)
    throw Error("本次生成预计费用超过单次上限，请减少内容或调整预算");
  return tx(async (q) => {
    await q("SELECT id FROM quota_guard WHERE id=1 FOR UPDATE");
    const live = (
      await q(
        "SELECT id FROM runs WHERE id=$1 AND claim=$2 AND status='running' AND lease_until>now()",
        [run.id, run.claim],
      )
    ).rows[0];
    if (!live) throw Error("任务执行权已失效，未调用模型");
    const prior = (
      await q(
        "SELECT run_id FROM model_budget WHERE run_id=$1 UNION ALL SELECT run_id FROM agent_model_calls WHERE run_id=$1",
        [run.id],
      )
    ).rows[0];
    if (prior)
      throw Error("该任务已预留过模型费用，拒绝重复调用；请创建明确重试任务");
    const used = BigInt(
      (
        await q(
          "SELECT coalesce(sum(reserved_micros),0)::text total FROM (SELECT reserved_micros FROM model_budget UNION ALL SELECT reserved_micros FROM agent_model_calls) charges",
        )
      ).rows[0].total,
    );
    if (used + amount > config.total)
      throw Error("模型总预算已达上限，未发起生成请求");
    await q(
      "INSERT INTO model_budget(run_id,claim,model,input_tokens,max_output_tokens,reserved_micros,input_rate,output_rate) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        run.id,
        run.claim,
        model,
        inputTokens,
        modelMaxOutput(),
        amount.toString(),
        config.inputRate.toString(),
        config.outputRate.toString(),
      ],
    );
    return amount;
  });
}

/** Explicit unmetered mode: zero fields mean NOT ESTIMATED, not free usage.
 * Retains durable one-dispatch-per-run and lease fencing without monetary limits.
 */
export async function claimUnmeteredDispatch(
  run: { id: string; claim: string },
  model: string,
) {
  return tx(async (q) => {
    await q("SELECT id FROM quota_guard WHERE id=1 FOR UPDATE");
    const live = (
      await q(
        "SELECT id FROM runs WHERE id=$1 AND claim=$2 AND status='running' AND lease_until>now()",
        [run.id, run.claim],
      )
    ).rows[0];
    if (!live) throw Error("任务执行权已失效，未调用模型");
    if (
      (
        await q(
          "SELECT run_id FROM model_budget WHERE run_id=$1 UNION ALL SELECT run_id FROM agent_model_calls WHERE run_id=$1",
          [run.id],
        )
      ).rows[0]
    )
      throw Error("该任务已派发过模型请求，拒绝重复调用；请创建明确重试任务");
    await q(
      "INSERT INTO model_budget(run_id,claim,model,input_tokens,max_output_tokens,reserved_micros,input_rate,output_rate) VALUES($1,$2,$3,0,$4,0,0,0)",
      [run.id, run.claim, model, modelMaxOutput()],
    );
  });
}
