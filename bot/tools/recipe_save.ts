import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { pixelCapMessage, sideSchema, stepsSchema } from "../lib/generation-limits";
import { outputFileExists } from "../lib/comfy-output";
import { saveFailure, saveRecipe } from "../lib/recipes";
import { loadSshEnv } from "../lib/ssh-env";

const keepSchema = z
  .object({
    verdict: z.literal("keep").optional(),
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
          remotePath: z.string().min(1),
        }),
      )
      .default([]),
    note: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    const message = pixelCapMessage(value.width, value.height);
    if (!message) return;
    ctx.addIssue({ code: "custom", message, path: ["width"] });
  });

const rejectSchema = z.object({
  verdict: z.literal("reject"),
  workflow: z.string().min(1),
  prompt: z.string().min(1),
  reason: z.string().min(1).max(500),
  model: z.string().min(1).optional(),
  sampler: z.string().min(1).max(64).optional(),
  scheduler: z.string().min(1).max(64).optional(),
  steps: stepsSchema.optional(),
  cfg: z.number().positive().optional(),
  seed: z.number().int().nonnegative().optional(),
  width: sideSchema.optional(),
  height: sideSchema.optional(),
  mode: z.enum(["generate", "edit"]).optional(),
});

const inputSchema = z.union([rejectSchema, keepSchema]);

export default defineTool({
  description:
    "Save a generation recipe. Call with the default verdict after the user clearly praises a finished image, copying fields from the comfy_run result, including each image remotePath under the GPU output folder. Call with verdict reject and a reason when the user clearly dislikes a result; that record is separate and recipe_list will not return it unless asked. The host rejects praise image paths outside that output folder, and it does not append a second copy of the same parameters. Never stores secrets.",
  execution: "server",
  effect: "write",
  inputSchema,
  async execute(input, ctx) {
    if (input.verdict === "reject") {
      try {
        const saved = saveFailure(ctx.stateRoot, {
          workflow: input.workflow,
          prompt: input.prompt,
          reason: input.reason,
          model: input.model,
          sampler: input.sampler,
          scheduler: input.scheduler,
          steps: input.steps,
          cfg: input.cfg,
          seed: input.seed,
          width: input.width,
          height: input.height,
          mode: input.mode,
        });
        if (saved.duplicate) {
          return {
            status: "exists" as const,
            id: saved.failure.id,
            savedAt: saved.failure.savedAt,
            model: saved.failure.model || null,
            text_encoder: null,
            vae: null,
            message: `Rejected attempt ${saved.failure.id} already stores this note.`,
          };
        }
        return {
          status: "ok" as const,
          id: saved.failure.id,
          savedAt: saved.failure.savedAt,
          model: saved.failure.model || null,
          text_encoder: null,
          vae: null,
          message: `Saved rejected attempt ${saved.failure.id}. recipe_list will not offer it as a default.`,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          status: "error" as const,
          id: null,
          savedAt: null,
          model: input.model ?? null,
          text_encoder: null,
          vae: null,
          message,
        };
      }
    }
    try {
      const { verdict: _verdict, ...recipe } = input;
      const env = loadSshEnv(ctx.stateRoot);
      for (const image of recipe.images) {
        if (!(await outputFileExists(env, image.remotePath))) {
          throw new Error(`Recipe image does not exist on the GPU: ${image.remotePath}`);
        }
      }
      const saved = saveRecipe(ctx.stateRoot, recipe);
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