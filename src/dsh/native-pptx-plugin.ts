import { writeFile } from "node:fs/promises";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { Context } from "@deepseek-ai/cordis";

export const name = "forma-native-pptx";
export const inject = ["tools"];

function validPlanImage(value: unknown) {
  if (value === undefined) return true;
  if (typeof value === "string" && /^source-(?:pdf|image)-\d+$/.test(value))
    return true;
  if (!value || typeof value !== "object") return false;
  const image = value as {
    alias?: unknown;
    source?: unknown;
    crop?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  };
  const alias = String(image.alias || image.source || "");
  if (!/^source-(?:pdf|image)-\d+$/.test(alias)) return false;
  if (!image.crop) return true;
  const values = [
    Number(image.crop.x),
    Number(image.crop.y),
    Number(image.crop.width),
    Number(image.crop.height),
  ];
  return (
    values.every(Number.isFinite) &&
    values.every((item) => item >= 0 && item <= 1) &&
    values[2] >= 0.02 &&
    values[3] >= 0.02 &&
    values[0] + values[2] <= 1.000001 &&
    values[1] + values[3] <= 1.000001
  );
}

export function apply(ctx: Context) {
  const output = process.env.FORMA_NATIVE_PLAN;
  const editsOutput = process.env.FORMA_NATIVE_EDITS;
  if (!output) throw Error("Missing native PPTX plan path");
  ctx.tools.register(
    defineTool({
      name: "submit_pptx_plan",
      description:
        "Submit a complete native PPTX page plan. The trusted host clones the original template, preserves masters/theme/layouts, inserts referenced source images, and writes final.pptx. Use only source image aliases from sources.json.",
      parameters: {
        plan: {
          type: "string",
          required: true,
          description:
            'Complete JSON, e.g. {"title":"...","slides":[{"layout":"cover","title":"...","subtitle":["..."]},{"layout":"content","title":"...","body":["..."],"image":"source-pdf-1"}]}',
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        const raw = Buffer.from(args.plan, "utf8");
        if (raw.length > 1024 * 1024) throw Error("PPTX plan exceeds 1MB");
        let plan: any;
        try {
          plan = JSON.parse(args.plan);
        } catch {
          throw Error("PPTX plan must be complete valid JSON");
        }
        if (
          !plan ||
          !Array.isArray(plan.slides) ||
          plan.slides.length < 1 ||
          plan.slides.length > 30
        )
          throw Error("PPTX plan must contain 1-30 slides");
        for (const [index, slide] of plan.slides.entries()) {
          if (!["cover", "content", "section"].includes(slide.layout))
            throw Error(
              `slides[${index}].layout must be cover, content, or section`,
            );
          if (typeof slide.title !== "string" || !slide.title.trim())
            throw Error(`slides[${index}].title is required`);
          for (const field of ["subtitle", "body"]) {
            if (
              slide[field] !== undefined &&
              (!Array.isArray(slide[field]) ||
                slide[field].some(
                  (line: unknown) =>
                    typeof line !== "string" || line.length > 1000,
                ))
            )
              throw Error(`slides[${index}].${field} must be text arrays`);
          }
          if (!validPlanImage(slide.image))
            throw Error(
              `slides[${index}].image must reference source-pdf-N/source-image-N from sources.json, optionally with a normalized crop`,
            );
        }
        await writeFile(output, JSON.stringify(plan), {
          flag: "wx",
          mode: 0o600,
        });
        exec.concludeTurn();
        return "Native PPTX plan accepted. Host build will preserve the template and create final.pptx.";
      },
    }),
  );
  if (!editsOutput) throw Error("Missing native PPTX edits path");
  ctx.tools.register(
    defineTool({
      name: "submit_pptx_edits",
      description:
        "Submit field-level edits to the current native PPTX. Only title, body, secondary and notes may be changed; all other slides, layouts, masters, images and formatting remain untouched.",
      parameters: {
        edits: {
          type: "string",
          required: true,
          description:
            'Complete JSON array, e.g. [{"slideId":"native-2","field":"title","value":"新标题"},{"slideId":"native-2","field":"body","value":["要点一","要点二"]}]',
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        const raw = Buffer.from(args.edits, "utf8");
        if (raw.length > 512 * 1024) throw Error("PPTX edits exceed 512KB");
        let edits: any;
        try {
          edits = JSON.parse(args.edits);
        } catch {
          throw Error("PPTX edits must be complete valid JSON");
        }
        if (!Array.isArray(edits) || edits.length < 1 || edits.length > 100)
          throw Error("PPTX edits must contain 1-100 operations");
        for (const [index, edit] of edits.entries()) {
          if (
            !edit ||
            typeof edit.slideId !== "string" ||
            !["title", "body", "secondary", "notes"].includes(edit.field)
          )
            throw Error(
              `edits[${index}] requires slideId and a supported field`,
            );
          if (
            ["body", "secondary"].includes(edit.field) &&
            (!Array.isArray(edit.value) ||
              edit.value.some((line: unknown) => typeof line !== "string"))
          )
            throw Error(`edits[${index}].value must be a text array`);
          if (
            ["title", "notes"].includes(edit.field) &&
            typeof edit.value !== "string"
          )
            throw Error(`edits[${index}].value must be text`);
        }
        await writeFile(editsOutput, JSON.stringify(edits), {
          flag: "wx",
          mode: 0o600,
        });
        exec.concludeTurn();
        return "Native PPTX edits accepted. Host will apply only these fields and preserve the rest of the deck.";
      },
    }),
  );
}
