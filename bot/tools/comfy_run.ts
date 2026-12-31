import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { rememberStateRoot } from "../lib/agent-state";
import { galleryBaseUrl, outputLinks } from "../lib/comfy-output";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";
import { ensureComfyTunnel } from "../lib/comfy-tunnel";
import { acceptImageRef, assertAusbossRequest } from "../lib/ausboss-gen-edit";
import { assertLocalImageFile, uploadComfyImage } from "../lib/comfy-upload";
import { buildPromptGraph, runPromptJob, type SavedImage } from "../lib/comfy-client";
import { assertInstalledSampler, assertOptionToken } from "../lib/workflow-bind";
import { findWorkflow, type WorkflowEntry } from "../lib/workflows/catalog";
import {
  batchSchema,
  DEFAULT_SIDE,
  MAX_BATCH,
  MAX_PIXELS,
  MAX_SIDE,
  MAX_STEPS,
  pixelCapMessage,
  sideSchema,
  stepsSchema,
} from "../lib/generation-limits";

const inputSchema = z
  .object({
    prompt: z.string().min(1),
    workflow: z.string().min(1).optional(),
    negative_prompt: z.string().optional(),
    width: sideSchema.optional(),
    height: sideSchema.optional(),
    seed: z.number().int().nonnegative().optional(),
    seed_mode: z.enum(["random", "increment"]).optional(),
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
    confirmed: z.literal(true),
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
    `Generate images with ComfyUI through the SSH tunnel. Images stay in /root/autodl-tmp/ComfyUI/output and are not copied to the local outputs directory. The result includes a view link for each image and a gallery link for the output folder. Call only on a later turn, after the user has confirmed the parameter table, and pass confirmed: true. The host rejects the call without it. width and height must be multiples of 8, at most ${MAX_SIDE}, and their product at most ${MAX_PIXELS}. steps must be 1–${MAX_STEPS}. count is 1–${MAX_BATCH} and runs serially in this call. Defaults to the Qwen-Image-2.1-UC text-to-image workflow. sampler and scheduler are optional overrides for that workflow and must be names this ComfyUI KSampler lists; omit them to keep er_sde and beta. Denoise stays on the template. For qwen21_ausboss_gen_edit pass workflow and mode "generate" or "edit". Edit requires image and does not take width or height. image is a ComfyUI name such as "photo.png [input]" or a local png, jpg, jpeg, webp, gif, or bmp path, which this tool uploads to ComfyUI input. That workflow keeps CFG 1, euler, and simple. A prompt containing the word mom on a Qwen-Image-2.1 base adds mom_face unless disable_lora or an explicit LoRA is set. Optional model, text_encoder, text_encoder_type, vae, and text_encoder_resolution override the UC template. Pass loras to stack several LoRAs. Does not invent workflow or model names. Never returns SSH credentials.`,
  execution: "server",
  effect: "write",
  inputSchema,
  async execute(input, ctx) {
    const images: Array<SavedImage & { viewUrl: string; downloadUrl: string }> = [];
    const seeds: number[] = [];
    let workflow: string | null = input.workflow ?? null;
    let selected: WorkflowEntry;
    try {
      selected = findWorkflow(input.workflow);
      if (selected.execution === "reference") {
        return {
          status: "error" as const,
          workflow: selected.id,
          seed: input.seed ?? null,
          seeds,
          model: input.model ?? null,
          text_encoder: input.text_encoder ?? null,
          vae: input.vae ?? null,
          lora_note: null,
          images,
          message: `Workflow ${selected.id} is registered for inspection only. comfy_run fills qwen21_uc_t2i and qwen21_ausboss_gen_edit only.`,
        };
      }
      if (selected.execution === "ausboss") {
        assertAusbossRequest({
          prompt: input.prompt,
          mode: input.mode,
          image: input.image,
          width: input.width,
          height: input.height,
          cfg: input.cfg,
          textEncoderResolution: input.text_encoder_resolution,
          sampler: input.sampler,
          scheduler: input.scheduler,
        });
        if (input.mode === "edit") {
          const ref = acceptImageRef(input.image);
          if (ref.kind === "local") assertLocalImageFile(ref.path, ctx.stateRoot);
        }
      } else if (input.mode !== undefined || input.image !== undefined) {
        throw new Error('mode and image belong to workflow qwen21_ausboss_gen_edit.');
      } else {
        if (input.sampler !== undefined) assertOptionToken(input.sampler, "sampler");
        if (input.scheduler !== undefined) assertOptionToken(input.scheduler, "scheduler");
      }
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      return {
        status: "error" as const,
        workflow,
        seed: input.seed ?? null,
        seeds,
        model: input.model ?? null,
        text_encoder: input.text_encoder ?? null,
        vae: input.vae ?? null,
        lora_note: null,
        images,
        message: raw,
      };
    }
    let loraNote: string | null = null;
    try {
      const env = loadSshEnv(ctx.stateRoot);
      const tunnel = await ensureComfyTunnel(env);
      let image = input.image;
      if (selected.execution === "ausboss" && input.mode === "edit") {
        const ref = acceptImageRef(input.image);
        image = ref.kind === "local"
          ? await uploadComfyImage(tunnel.localBaseUrl, assertLocalImageFile(ref.path, ctx.stateRoot))
          : ref.name;
      } else if (selected.execution === "prompt" && (input.sampler !== undefined || input.scheduler !== undefined)) {
        await assertInstalledSampler(tunnel.localBaseUrl, input.sampler, input.scheduler);
      }
      rememberStateRoot(ctx.stateRoot);
      const count = input.count ?? 1;
      let resolved: ReturnType<typeof buildPromptGraph>["resolved"] | null = null;
      for (let index = 0; index < count; index += 1) {
        const graph = buildPromptGraph(input.workflow, {
          prompt: input.prompt,
          negativePrompt: input.negative_prompt,
          width: input.width,
          height: input.height,
          seed: seedFor(index, input.seed, input.seed_mode),
          steps: input.steps,
          cfg: input.cfg,
          sampler: input.sampler,
          scheduler: input.scheduler,
          model: input.model,
          textEncoder: input.text_encoder,
          textEncoderType: input.text_encoder_type,
          textEncoderResolution: input.text_encoder_resolution,
          vae: input.vae,
          mode: input.mode,
          image,
          lora: input.lora,
          loraStrength: input.lora_strength,
          loras: input.loras?.map((lora) => ({
            name: lora.name,
            strength: lora.strength,
            strengthClip: lora.strength_clip,
          })),
          disableLora: input.disable_lora,
        });
        workflow = graph.workflow.id;
        if (index === 0) loraNote = graph.loraNote;
        resolved = graph.resolved;
        const saved = await runPromptJob(tunnel.localBaseUrl, graph.prompt);
        seeds.push(graph.seed);
        images.push(...saved.map((image) => ({ ...image, ...outputLinks(image) })));
      }
      return {
        status: "ok" as const,
        workflow,
        ...resolved,
        seed: seeds[0] ?? null,
        seeds,
        lora_note: loraNote,
        images,
        galleryUrl: galleryBaseUrl(),
        message: `Generated ${images.length} image(s) with ${workflow} using ${resolved?.model ?? "the template model"}. Files stayed in /root/autodl-tmp/ComfyUI/output. Gallery: ${galleryBaseUrl()}`,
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
        workflow,
        seed: seeds[0] ?? input.seed ?? null,
        seeds,
        model: input.model ?? null,
        text_encoder: input.text_encoder ?? null,
        vae: input.vae ?? null,
        lora_note: loraNote,
        images,
        message: redactSecrets(raw, [secret]),
      };
    }
  },
});

function seedFor(
  index: number,
  seed: number | undefined,
  mode: "random" | "increment" | undefined,
): number | undefined {
  if (seed === undefined) return undefined;
  if (index === 0) return seed;
  if (mode === "increment") return seed + index;
  return undefined;
}