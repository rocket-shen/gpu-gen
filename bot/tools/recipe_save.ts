import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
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
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  steps: z.number().int().positive(),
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
});

export default defineTool({
  description:
    "Save a highly rated generation recipe for later reference. Call only after the user clearly praises a finished image. Stores workflow, model, text encoder, VAE, prompts, size, sampler settings, seed, LoRAs, and output paths. Copy these fields from the comfy_run result; do not invent filenames. Never stores secrets.",
  execution: "server",
  effect: "write",
  inputSchema,
  async execute(input, ctx) {
    const recipe = saveRecipe(ctx.stateRoot, input);
    return {
      status: "ok" as const,
      id: recipe.id,
      savedAt: recipe.savedAt,
      model: recipe.model,
      text_encoder: recipe.text_encoder,
      vae: recipe.vae,
      message: `Saved recipe ${recipe.id} for ${recipe.workflow} (${recipe.model}).`,
    };
  },
});