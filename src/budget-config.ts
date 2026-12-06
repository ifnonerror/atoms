/** Optional monetary controls; this project explicitly disables them in `.env`. */
export function monetaryBudgetEnabled(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.MODEL_BUDGET_MODE || "limited";
  if (mode !== "limited" && mode !== "disabled")
    throw Error("MODEL_BUDGET_MODE must be limited or disabled");
  return mode === "limited";
}
/** Monetary values use integer micro-USD; no floating-point balance arithmetic. */
export function usdMicros(value: string | undefined, name: string): bigint {
  if (!value || !/^\d+(?:\.\d{1,6})?$/.test(value))
    throw Error(name + " 必须为最多六位小数的非负美元金额");
  const [whole, decimal = ""] = value.split(".");
  const result = BigInt(whole) * 1_000_000n + BigInt(decimal.padEnd(6, "0"));
  if (result > 1_000_000_000_000n) throw Error(name + " 超过配置安全范围");
  return result;
}
export function budgetConfig(env: NodeJS.ProcessEnv = process.env) {
  const total = usdMicros(env.MODEL_TOTAL_BUDGET_USD, "MODEL_TOTAL_BUDGET_USD");
  const perRequest = usdMicros(
    env.MODEL_REQUEST_LIMIT_USD,
    "MODEL_REQUEST_LIMIT_USD",
  );
  const inputRate = usdMicros(
    env.MODEL_INPUT_USD_PER_MTOK,
    "MODEL_INPUT_USD_PER_MTOK",
  );
  const outputRate = usdMicros(
    env.MODEL_OUTPUT_USD_PER_MTOK,
    "MODEL_OUTPUT_USD_PER_MTOK",
  );
  if (!inputRate || !outputRate)
    throw Error("模型价格必须大于零，请按供应商实际价格配置");
  return { total, perRequest, inputRate, outputRate };
}
/** max_tokens is required by the provider protocol, not a spending cap.
 * DeepSeek's current published maximum is 384K. Other providers can override it.
 */
export function modelMaxOutput(env: NodeJS.ProcessEnv = process.env) {
  const value = env.MODEL_MAX_OUTPUT_TOKENS || "384000";
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error("MODEL_MAX_OUTPUT_TOKENS 必须为正整数");
  return Number(value);
}
/** 0 means unlimited. A positive value is an optional runaway-loop guard. */
export function modelCallLimit(env: NodeJS.ProcessEnv = process.env) {
  const value = env.MODEL_MAX_CALLS || "0";
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error("MODEL_MAX_CALLS 必须为非负整数");
  return Number(value);
}
/** Includes a 10% margin; rates are USD per million tokens. */
export function requestCeiling(
  inputTokens: number,
  config: ReturnType<typeof budgetConfig>,
) {
  if (
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 1 ||
    inputTokens > 2_000_000
  )
    throw Error("模型 token 计数响应无效");
  const numerator =
    BigInt(inputTokens) * config.inputRate +
    BigInt(modelMaxOutput()) * config.outputRate;
  return (numerator * 110n + 99_999_999n) / 100_000_000n;
}
