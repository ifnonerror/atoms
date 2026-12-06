import { parserEndpoint } from "./parser-contract.js";
import { budgetConfig, monetaryBudgetEnabled } from "./budget-config.js";
/** Fail closed before creating stores or starting any service role. */
export function assertRuntimeConfig(env: NodeJS.ProcessEnv = process.env) {
  for (const name of [
    "DAILY_RUN_LIMIT",
    "VISITOR_DAILY_RUN_LIMIT",
    "GLOBAL_OUTSTANDING_RUN_LIMIT",
    "GLOBAL_MODEL_CONCURRENCY",
    "MODEL_MAX_CALLS",
  ]) {
    if (
      env[name] !== undefined &&
      (!/^\d+$/.test(env[name]!) || !Number.isSafeInteger(Number(env[name])))
    )
      throw Error(`${name} 必须为非负整数`);
  }
  if (env.GLOBAL_MODEL_CONCURRENCY === "0")
    throw Error("GLOBAL_MODEL_CONCURRENCY 必须大于零");
  if (env.NODE_ENV !== "production") return;
  if (monetaryBudgetEnabled(env)) budgetConfig(env);
  parserEndpoint(env);
  for (const name of [
    "DATABASE_URL",
    "S3_ENDPOINT",
    "S3_BUCKET",
    "S3_ACCESS_KEY",
    "S3_SECRET_KEY",
    "APP_ORIGIN",
    "PREVIEW_ORIGIN",
  ])
    if (!env[name]) throw Error(`生产部署缺少必需配置：${name}`);
  if (!/^postgres(?:ql)?:\/\//.test(env.DATABASE_URL!))
    throw Error("生产数据库必须为 PostgreSQL");
  const origins = ["APP_ORIGIN", "PREVIEW_ORIGIN"].map((name) => {
    const value = env[name]!;
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.origin !== value
    )
      throw Error(`${name} 必须为不含路径的 HTTPS 来源`);
    return url.origin;
  });
  if (origins[0] === origins[1]) throw Error("预览来源必须与工作台不同");
}

export class InputError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "InputError";
    this.statusCode = statusCode;
  }
}
