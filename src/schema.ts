import { z } from "zod";
import {
  MAX_SLIDE_COUNT,
  MAX_WEB_CSS_CHARS,
  MAX_WEB_HTML_CHARS,
  MAX_WEB_JS_CHARS,
} from "./limits.js";
export const Theme = z.object({
  name: z.string().max(60),
  background: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  foreground: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  accent: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  headingFont: z.string().max(100).optional(),
  bodyFont: z.string().max(100).optional(),
});
export const Slide = z
  .object({
    id: z.string().min(1).max(80),
    layout: z.enum([
      "cover",
      "section",
      "bullets",
      "two-column",
      "image",
      "summary",
      "table",
    ]),
    title: z.string().max(160),
    body: z.array(z.string().max(600)).max(8),
    secondary: z.array(z.string().max(600)).max(8).default([]),
    imageId: z.string().optional(),
    notes: z.string().max(4000).optional(),
    table: z
      .object({
        columns: z.array(z.string().min(1).max(80)).min(2).max(4),
        rows: z
          .array(z.array(z.string().max(160)).min(2).max(4))
          .min(1)
          .max(5),
      })
      .optional(),
  })
  .superRefine((s, c) => {
    if (s.layout === "image" && !s.imageId)
      c.addIssue({ code: "custom", message: "图片页缺少图片资源" });
    if (s.layout !== "image" && s.imageId)
      c.addIssue({ code: "custom", message: "图片资源必须使用image布局" });
    if (s.layout !== "two-column" && s.secondary.length)
      c.addIssue({
        code: "custom",
        message: "第二栏内容必须使用two-column布局",
      });
    if (s.layout === "table") {
      if (!s.table)
        c.addIssue({ code: "custom", message: "表格页缺少表格数据" });
      if (s.body.length || s.secondary.length || s.imageId)
        c.addIssue({
          code: "custom",
          message: "表格页不能混入未渲染正文或图片",
        });
    } else if (s.table)
      c.addIssue({ code: "custom", message: "表格数据必须使用table布局" });
    if (s.table?.rows.some((row) => row.length !== s.table!.columns.length))
      c.addIssue({ code: "custom", message: "表格行列数不一致" });
  });
export const Deck = z
  .object({
    kind: z.literal("slides"),
    schemaVersion: z.literal(1),
    title: z.string().max(160),
    theme: Theme,
    slides: z.array(Slide).min(1).max(MAX_SLIDE_COUNT),
  })
  .superRefine((d, c) => {
    if (new Set(d.slides.map((s) => s.id)).size !== d.slides.length)
      c.addIssue({ code: "custom", message: "幻灯片 ID 重复" });
  });
export const WebArtifact = z.object({
  kind: z.literal("web_app"),
  schemaVersion: z.literal(1),
  title: z.string().max(160),
  html: z.string().min(10).max(MAX_WEB_HTML_CHARS),
  css: z.string().max(MAX_WEB_CSS_CHARS),
  js: z.string().max(MAX_WEB_JS_CHARS),
});
export const Artifact = z.union([Deck, WebArtifact]);
export type DeckData = z.infer<typeof Deck>;
export type WebArtifactData = z.infer<typeof WebArtifact>;
export type ArtifactData = z.infer<typeof Artifact>;
export type Validation = {
  scope: string;
  status: "passed" | "failed" | "not_run";
  detail: string;
};
export function checksFor(a: ArtifactData): Validation[] {
  return [
    {
      scope: "结构检查",
      status: "passed",
      detail: "结构、内容长度和产物类型检查通过",
    },
    {
      scope: "运行检查",
      status: "not_run",
      detail: "尚未执行通用浏览器运行检查",
    },
    { scope: "交互检查", status: "not_run", detail: "需要操作预览验证" },
    { scope: "视觉检查", status: "not_run", detail: "需要人工检查布局" },
  ];
}
export function parseModelJson(text: string) {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/, "")
    .replace(/\s*```$/, "");
  let value: unknown;
  try {
    value = JSON.parse(stripped);
  } catch {
    throw Error(
      "模型输出不是完整有效的 JSON，未保存新版本；已有版本不受影响。请缩小修改范围后手动重试。",
    );
  }
  return Artifact.parse(value);
}
