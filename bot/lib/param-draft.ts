import type { HostKvApi, JsonValue } from "@grok/agent-sdk";
import { buildPromptGraph } from "./comfy-client";
import { findWorkflow } from "./workflows/catalog";

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export type ParamDraft = {
  id: string;
  exp: number;
  workflow: string;
  prompt: string;
  negative_prompt: string;
  model: string;
  text_encoder: string;
  text_encoder_type: string;
  vae: string;
  width: number | null;
  height: number | null;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  seed: number | null;
  text_encoder_resolution: number;
  lora: string;
  lora_strength: number;
  loras: Array<{ name: string; strength: number; strength_clip?: number }>;
  count: number;
  mode: "generate" | "edit" | null;
  image: string | null;
};

export type ParamJob = {
  status: "running" | "ok" | "error";
  message: string;
  galleryUrl: string | null;
  images: Array<{ filename: string; viewUrl: string }>;
};

export type ParamFormInput = {
  prompt: string;
  workflow?: string;
  negative_prompt?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfg?: number;
  model?: string;
  text_encoder?: string;
  text_encoder_type?: string;
  text_encoder_resolution?: number;
  vae?: string;
  lora?: string;
  lora_strength?: number;
  loras?: Array<{ name: string; strength: number; strength_clip?: number }>;
  disable_lora?: boolean;
  count?: number;
  mode?: "generate" | "edit";
  image?: string;
  sampler?: string;
  scheduler?: string;
};

export function paramsBaseUrl(): string {
  const port = process.env.AGENT_SERVE_PORT || process.env.PORT || "3000";
  return `http://127.0.0.1:${port}/gpu-gen/v1/channels/params`;
}

export function paramsBaseFromRequest(request: Request): string {
  const url = new URL(request.url);
  const marker = "/v1/channels/params";
  const index = url.pathname.indexOf(marker);
  if (index < 0) return paramsBaseUrl();
  return `${url.origin}${url.pathname.slice(0, index + marker.length)}`;
}

export function fillParamDraft(input: ParamFormInput): ParamDraft {
  const workflow = findWorkflow(input.workflow);
  if (workflow.execution === "reference") {
    throw new Error(`Workflow ${workflow.id} cannot be filled on the parameter form.`);
  }
  const graph = buildPromptGraph(workflow.id, {
    prompt: input.prompt,
    negativePrompt: input.negative_prompt,
    width: input.width,
    height: input.height,
    seed: input.seed ?? 1,
    steps: input.steps,
    cfg: input.cfg,
    sampler: input.sampler,
    scheduler: input.scheduler,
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
    mode: input.mode,
    image: input.image,
  });
  const resolved = graph.resolved;
  const first = resolved.loras[0];
  return {
    id: newDraftId(),
    exp: Date.now() + DRAFT_TTL_MS,
    workflow: graph.workflow.id,
    prompt: resolved.prompt || input.prompt,
    negative_prompt: resolved.negative_prompt,
    model: resolved.model,
    text_encoder: resolved.text_encoder,
    text_encoder_type: resolved.text_encoder_type,
    vae: resolved.vae,
    width: resolved.width,
    height: resolved.height,
    steps: resolved.steps,
    cfg: resolved.cfg,
    sampler: resolved.sampler,
    scheduler: resolved.scheduler,
    seed: input.seed ?? null,
    text_encoder_resolution: resolved.text_encoder_resolution,
    lora: first?.name ?? "",
    lora_strength: first?.strength ?? 0.8,
    loras: resolved.loras,
    count: input.count ?? 1,
    mode: resolved.mode,
    image: input.image ?? resolved.source_image,
  };
}

export async function saveParamDraft(kv: HostKvApi, draft: ParamDraft): Promise<void> {
  await kv.put(draftKey(draft.id), draft as unknown as JsonValue);
}

export async function loadParamDraft(kv: HostKvApi, id: string): Promise<ParamDraft | null> {
  const value = await kv.get(draftKey(id));
  if (!isDraft(value)) return null;
  if (value.exp < Date.now()) {
    await kv.delete(draftKey(id));
    await kv.delete(jobKey(id));
    return null;
  }
  return value;
}

export async function saveParamJob(kv: HostKvApi, id: string, job: ParamJob): Promise<void> {
  await kv.put(jobKey(id), job as unknown as JsonValue);
}

export async function loadParamJob(kv: HostKvApi, id: string): Promise<ParamJob | null> {
  const value = await kv.get(jobKey(id));
  return isJob(value) ? value : null;
}

function draftKey(id: string): string {
  return `param-draft:${id}`;
}

function jobKey(id: string): string {
  return `param-job:${id}`;
}

function newDraftId(): string {
  return `pf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function isDraft(value: JsonValue | undefined): value is ParamDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return typeof value.id === "string" && typeof value.prompt === "string" && typeof value.workflow === "string";
}

function isJob(value: JsonValue | undefined): value is ParamJob {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return value.status === "running" || value.status === "ok" || value.status === "error";
}
