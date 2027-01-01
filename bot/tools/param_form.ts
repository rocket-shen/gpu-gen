import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { rememberStateRoot } from "../lib/agent-state";
import {
  batchSchema,
  DEFAULT_SIDE,
  MAX_PIXELS,
  MAX_SIDE,
  MAX_STEPS,
  pixelCapMessage,
  sideSchema,
  stepsSchema,
} from "../lib/generation-limits";
import { fillParamDraft, paramsBaseUrl, saveParamDraft } from "../lib/param-draft";

const inputSchema = z
  .object({
    prompt: z.string().min(1),
    workflow: z.string().min(1).optional(),
    negative_prompt: z.string().optional(),
    width: sideSchema.optional(),
    height: sideSchema.optional(),
    seed: z.number().int().nonnegative().optional(),
    steps: stepsSchema.optional(),
    cfg: z.number().positive().optional(),
    model: z.string().min(1).optional(),
    text_encoder: z.string().min(1).optional(),
    text_encoder_type: z.string().min(1).optional(),
    text_encoder_resolution: z.number().int().positive().optional(),
    vae: z.string().min(1).optional(),
    lora: z.string().min(1).optional(),
    lora_strength: z.number().optional(),
    loras: z
      .array(
        z.object({
          name: z.string().min(1),
          strength: z.number(),
          strength_clip: z.number().optional(),
        }),
      )
      .optional(),
    disable_lora: z.boolean().optional(),
    count: batchSchema.optional(),
    mode: z.enum(["generate", "edit"]).optional(),
    image: z.string().min(1).max(1024).optional(),
    sampler: z.string().min(1).max(64).optional(),
    scheduler: z.string().min(1).max(64).optional(),
  })
  .superRefine((value, ctx) => {
    const message = pixelCapMessage(value.width ?? DEFAULT_SIDE, value.height ?? DEFAULT_SIDE);
    if (!message) return;
    ctx.addIssue({ code: "custom", message, path: ["width"] });
  });

export default defineTool({
  description:
    `Save the proposed generation parameters and return a form link. The page lets the user change models with dropdowns and numeric values with sliders, then confirm generation. Call this instead of printing a Markdown parameter table. Do not call comfy_run in the same turn. width and height must be multiples of 8, at most ${MAX_SIDE}, and their product at most ${MAX_PIXELS}. steps must be 1–${MAX_STEPS}. Does not generate an image. Never returns SSH credentials.`,
  execution: "server",
  effect: "write",
  inputSchema,
  async execute(input, ctx) {
    rememberStateRoot(ctx.stateRoot);
    try {
      const draft = fillParamDraft(input);
      await saveParamDraft(ctx.host.kv, draft);
      const formUrl = `${paramsBaseUrl()}?id=${encodeURIComponent(draft.id)}`;
      return {
        status: "ok" as const,
        id: draft.id,
        formUrl,
        workflow: draft.workflow,
        message: `Parameter form: ${formUrl}`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: "error" as const,
        id: null,
        formUrl: null,
        workflow: input.workflow ?? null,
        message,
      };
    }
  },
});
