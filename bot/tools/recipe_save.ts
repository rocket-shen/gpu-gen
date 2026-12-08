import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { pixelCapMessage, sideSchema, stepsSchema } from "../lib/generation-limits";
import { saveRecipe } from "../lib/recipes";

const inputSchema = z.object({
  workflow: z.string().min(1),
  model: z.string().min(1),
  text_encoder: z.string().min(1),
  text_encoder_type: z.string().min(1).optional(),
  vae: z.string().min(1).optional(),
  text_encoder_resolution: z.number().int().positive().optional(),
  prompt: z.string().min(1),
  negative_prompt: z.string(),
  width: sideSchema,
  height: sideSchema,
  steps: stepsSchema,
  cfg: z.number().positive(),
  sampler: z.string().min(1),
  scheduler: z.string().min(1),
  seed: z.number().int().nonnegative(),
  loras: z
    .array(
      z.object({
        name: z.string().min(1),
        strength: z.number(),
        strength_clip: z.number().optional(),
      }),
    )
    .default([]),
  images: z
    .array(
      z.object({
        filename: z.string().min(1),
        localPath: z.string().min(1),
      }),
    )
    .default([]),
  note: z.string().optional(),
}).superRefine((value, ctx) => {
  const message = pixelCapMessage(value.width, value.height);
  if (!message) return;
  ctx.addIssue({ code: "custom", message, path: ["width"] });
});

export default defineTool({
  description:
    "Save a highly rated generation recipe for later reference. Call only after the user clearly praises a finished image. Stores workflow, model, text encoder, VAE, prompts, size, sampler settings, seed, LoRAs, and output paths. Copy these fields from the comfy_run result. The host rejects image paths that are missing or outside the outputs directory, and it does not append a second copy when the same parameters are already saved. Never stores secrets.",
  execution: "server",
  effect: "write",
  inputSchema,
  async execute(input, ctx) {
    try {
      const saved = saveRecipe(ctx.stateRoot, input);
      if (saved.duplicate) {
        return {
          status: "exists" as const,
          id: saved.recipe.id,
          savedAt: saved.recipe.savedAt,
          model: saved.recipe.model,
          text_encoder: saved.recipe.text_encoder,
          vae: saved.recipe.vae ?? null,
          message: `Recipe ${saved.recipe.id} already stores these parameters.`,
        };
      }
      return {
        status: "ok" as const,
        id: saved.recipe.id,
        savedAt: saved.recipe.savedAt,
        model: saved.recipe.model,
        text_encoder: saved.recipe.text_encoder,
        vae: saved.recipe.vae ?? null,
        message: `Saved recipe ${saved.recipe.id} for ${saved.recipe.workflow} (${saved.recipe.model}).`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: "error" as const,
        id: null,
        savedAt: null,
        model: input.model,
        text_encoder: input.text_encoder,
        vae: input.vae ?? null,
        message,
      };
    }
  },
});