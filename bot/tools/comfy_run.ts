import { dirname, join } from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";
import { ensureComfyTunnel } from "../lib/comfy-tunnel";
import { buildPromptGraph, runPromptJob } from "../lib/comfy-client";

const inputSchema = z.object({
  prompt: z.string().min(1),
  workflow: z.string().min(1).optional(),
  negative_prompt: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  seed: z.number().int().nonnegative().optional(),
  steps: z.number().int().positive().optional(),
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
});

export default defineTool({
  description:
    "Generate an image with ComfyUI through the SSH tunnel. Call only on a later turn, after the user has confirmed the parameter table. Defaults to the Qwen-Image-2.1-UC text-to-image workflow. Optional model, text_encoder, text_encoder_type, vae, and text_encoder_resolution override the template; omit them to keep the template values. Pass loras to stack several LoRAs in one call. Does not invent workflow or model names. Never returns SSH credentials.",
  execution: "server",
  effect: "write",
  inputSchema,
  async execute(input, ctx) {
    try {
      const env = loadSshEnv(ctx.stateRoot);
      const tunnel = await ensureComfyTunnel(env);
      const graph = buildPromptGraph(input.workflow, {
        prompt: input.prompt,
        negativePrompt: input.negative_prompt,
        width: input.width,
        height: input.height,
        seed: input.seed,
        steps: input.steps,
        cfg: input.cfg,
        model: input.model,
        textEncoder: input.text_encoder,
        textEncoderType: input.text_encoder_type,
        textEncoderResolution: input.text_encoder_resolution,
        vae: input.vae,
        lora: input.lora,
        loraStrength: input.lora_strength,
        loras: input.loras?.map((lora) => ({
          name: lora.name,
          strength: lora.strength,
          strengthClip: lora.strength_clip,
        })),
        disableLora: input.disable_lora,
      });
      const images = await runPromptJob(
        tunnel.localBaseUrl,
        graph.prompt,
        join(dirname(ctx.stateRoot), "outputs"),
      );
      return {
        status: "ok" as const,
        workflow: graph.workflow.id,
        ...graph.resolved,
        images,
        message: `Generated ${images.length} image(s) with ${graph.workflow.title} using ${graph.resolved.model}.`,
      };
    } catch (error) {
      let secret = "";
      try {
        secret = loadSshEnv(ctx.stateRoot).password;
      } catch {
        // The env file itself may be the failure.
      }
      const raw = error instanceof Error ? error.message : String(error);
      return {
        status: "error" as const,
        workflow: input.workflow ?? null,
        seed: input.seed ?? null,
        model: input.model ?? null,
        text_encoder: input.text_encoder ?? null,
        vae: input.vae ?? null,
        images: [],
        message: redactSecrets(raw, [secret]),
      };
    }
  },
});