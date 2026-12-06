import { z } from "zod";
import { MAX_EXTRACTED_TEXT_CHARS } from "./limits.js";
const source = z
  .object({
    part: z.string().max(512),
    page: z.number().int().positive().optional(),
    slideId: z.string().max(200).optional(),
    paragraph: z.number().int().nonnegative().optional(),
    table: z.number().int().nonnegative().optional(),
  })
  .strict();
export const NormalizedAttachment = z
  .object({
    kind: z.enum(["image", "text", "pdf"]),
    text: z.string().max(MAX_EXTRACTED_TEXT_CHARS),
    mime: z.string().max(150),
    warnings: z.array(z.string().max(2000)).max(100),
    pages: z.number().int().positive().max(40).optional(),
    mode: z.enum(["visual", "extracted"]),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    parts: z
      .array(
        z
          .object({
            type: z.enum(["text", "table", "notes", "image"]),
            text: z.string().max(MAX_EXTRACTED_TEXT_CHARS).optional(),
            rows: z
              .array(z.array(z.string().max(100000)).max(100))
              .max(1000)
              .optional(),
            imageIndex: z.number().int().min(0).max(7).optional(),
            source,
          })
          .strict(),
      )
      .max(4000),
    images: z
      .array(
        z
          .object({
            mime: z.literal("image/png"),
            contentHash: z.string().regex(/^[a-f0-9]{64}$/),
            width: z.number().int().positive().max(10000),
            height: z.number().int().positive().max(10000),
            source,
            base64: z
              .string()
              .max(12 * 1024 * 1024)
              .regex(/^[A-Za-z0-9+/]*={0,2}$/),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    template: z
      .object({
        theme: z
          .object({
            name: z.string().min(1).max(160),
            background: z.string().regex(/^#[a-fA-F0-9]{6}$/),
            foreground: z.string().regex(/^#[a-fA-F0-9]{6}$/),
            accent: z.string().regex(/^#[a-fA-F0-9]{6}$/),
            headingFont: z.string().max(100).optional(),
            bodyFont: z.string().max(100).optional(),
          })
          .strict(),
        layouts: z
          .array(
            z
              .object({
                name: z.string().max(160),
                placeholders: z
                  .array(
                    z
                      .object({
                        type: z.string().max(80),
                        x: z.number().min(0).max(1),
                        y: z.number().min(0).max(1),
                        w: z.number().min(0).max(1),
                        h: z.number().min(0).max(1),
                      })
                      .strict(),
                  )
                  .max(30),
              })
              .strict(),
          )
          .max(50),
      })
      .strict()
      .optional(),
  })
  .strict();
export function parserEndpoint(env: NodeJS.ProcessEnv = process.env) {
  if (!env.PARSER_URL) {
    if (env.NODE_ENV === "production")
      throw Error("生产部署缺少必需配置：PARSER_URL");
    return null;
  }
  const url = new URL(env.PARSER_URL);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw Error("PARSER_URL必须为受信任解析服务来源，不含路径或凭据");
  if (!env.PARSER_TOKEN || env.PARSER_TOKEN.length < 32)
    throw Error("PARSER_TOKEN至少32字符");
  return url.origin;
}
