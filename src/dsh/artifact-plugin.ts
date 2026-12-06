import { writeFile } from "node:fs/promises";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { Context } from "@deepseek-ai/cordis";
import { validateArtifact } from "../validate.js";
import { ThemeId, applyTheme } from "../themes.js";
import type { ArtifactData } from "../schema.js";
import { MAX_ARTIFACT_BYTES } from "../limits.js";
export const name = "forma-artifact";
export const inject = ["tools"];
/** The only model-facing tool. No model-supplied paths or executable host commands. */
export function apply(ctx: Context) {
  const output = process.env.FORMA_ARTIFACT_OUTPUT;
  if (!output) throw Error("Missing artifact output path");
  const policy = JSON.parse(process.env.FORMA_ARTIFACT_POLICY || "{}");
  ctx.tools.register(
    defineTool({
      name: "submit_artifact",
      description:
        "Validate and submit the complete application/deck JSON. Validation errors are returned for correction. Success ends the task. This checks structure, syntax and controlled layout, NOT real interaction or visual quality.",
      parameters: {
        json: {
          type: "string",
          required: true,
          description: "Complete artifact encoded as JSON",
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted();
        if (Buffer.byteLength(args.json) > MAX_ARTIFACT_BYTES)
          throw Error("Artifact exceeds the 4MB safety bound");
        let artifact: ArtifactData = JSON.parse(args.json);
        if (artifact.kind !== policy.kind)
          throw Error("Artifact kind differs from project");
        if (artifact.kind === "slides") {
          if (policy.themeId)
            artifact = applyTheme(artifact, ThemeId.parse(policy.themeId));
          const available = new Set(policy.availableImages || []);
          if (
            policy.requireSourceImage &&
            !artifact.slides.some((slide) => slide.imageId)
          )
            throw Error(
              "User requested original charts/template images. At least one image slide must reference an available source imageId; do not redraw charts with CSS/SVG.",
            );
          if (
            artifact.slides.some((s) => s.imageId && !available.has(s.imageId))
          )
            throw Error("Image is not owned by current project");
        }
        const checked = await validateArtifact(artifact);
        exec.signal.throwIfAborted();
        await writeFile(output, JSON.stringify(checked), {
          flag: "wx",
          mode: 0o600,
        });
        exec.concludeTurn();
        return "Artifact submitted. Basic checks passed; interaction and visual acceptance remain separate.";
      },
    }),
  );
}
