import { transform } from "esbuild";
import { Artifact, type ArtifactData, checksFor } from "./schema.js";
import { checkDeckLayout } from "./layout.js";
export class ArtifactValidationError extends Error {
  readonly name = "ArtifactValidationError";
}
export async function validateArtifact(value: unknown) {
  const a = Artifact.parse(value),
    checks = checksFor(a);
  if (a.kind === "web_app") {
    if (
      /<\s*(script|iframe|object|embed|link|base|form|meta)\b|\bon\w+\s*=|javascript:/i.test(
        a.html,
      )
    )
      throw new ArtifactValidationError("HTML 含不允许的活动内容或跳转");
    if (/@import|url\s*\(/i.test(a.css))
      throw new ArtifactValidationError("首版 CSS 不支持外部资源");
    if (
      /\b(localStorage|sessionStorage|fetch|XMLHttpRequest|WebSocket|Worker|eval|Function|importScripts|cookie)\b|\bimport\s*\(|\brequire\s*\(/.test(
        a.js,
      )
    )
      throw new ArtifactValidationError(
        "代码使用了不支持的存储或外部执行能力，请使用 projectData SDK",
      );
    try {
      await transform(a.js, { loader: "js", target: "es2022" });
    } catch (error) {
      throw new ArtifactValidationError(
        (error as Error).message.slice(0, 4000),
      );
    }
    checks.push({
      scope: "JavaScript 语法",
      status: "passed",
      detail: "esbuild 语法解析通过，未执行服务器代码",
    });
  } else {
    try {
      checkDeckLayout(a);
    } catch (error) {
      throw new ArtifactValidationError(
        (error as Error).message.slice(0, 4000),
      );
    }
    checks.push({
      scope: "布局边界",
      status: "passed",
      detail: "基于受控布局的文字容量检查通过，不等于实际 Office 视觉验收",
    });
  }
  return { artifact: a as ArtifactData, checks };
}
