export type WorkflowKind = "image" | "video";

/** prompt: qwen21_uc_t2i filler. ausboss: qwen21_ausboss_gen_edit filler. reference: not executed. */
export type WorkflowExecution = "prompt" | "ausboss" | "reference";

export type FieldBind = {
  node: string;
  classType: string;
  field: string;
};

/** Declarative writes for a KSampler-shaped graph. AusBoss stays on its own filler. */
export type PromptBinding = {
  prompt: FieldBind;
  negativePrompt: FieldBind;
  width: FieldBind;
  height: FieldBind;
  seed: FieldBind;
  steps: FieldBind;
  cfg: FieldBind;
  sampler: FieldBind;
  scheduler: FieldBind;
  textEncoderResolution: FieldBind;
  model: FieldBind;
  textEncoder: FieldBind;
  textEncoderType: FieldBind;
  vae: FieldBind;
  loras: FieldBind;
};

const QWEN_UC_T2I_BINDING: PromptBinding = {
  model: { node: "1", classType: "UNETLoader", field: "unet_name" },
  textEncoder: { node: "2", classType: "CLIPLoader", field: "clip_name" },
  textEncoderType: { node: "2", classType: "CLIPLoader", field: "type" },
  vae: { node: "3", classType: "VAELoader", field: "vae_name" },
  loras: { node: "4", classType: "AUSBOSS_NODES_LoraLoader", field: "loras" },
  prompt: { node: "6", classType: "TextEncodeQwenImage21", field: "prompt" },
  negativePrompt: { node: "6", classType: "TextEncodeQwenImage21", field: "negative_prompt" },
  textEncoderResolution: { node: "6", classType: "TextEncodeQwenImage21", field: "resolution" },
  width: { node: "7", classType: "EmptyLatentImage", field: "width" },
  height: { node: "7", classType: "EmptyLatentImage", field: "height" },
  seed: { node: "8", classType: "KSampler", field: "seed" },
  steps: { node: "8", classType: "KSampler", field: "steps" },
  cfg: { node: "8", classType: "KSampler", field: "cfg" },
  sampler: { node: "8", classType: "KSampler", field: "sampler_name" },
  scheduler: { node: "8", classType: "KSampler", field: "scheduler" },
};

export type WorkflowEntry = {
  id: string;
  title: string;
  kind: WorkflowKind;
  execution: WorkflowExecution;
  file: string;
  description: string;
  /** Civitai base-model families this workflow may adopt. */
  families: readonly string[];
  /** Present only for execution "prompt". */
  binding?: PromptBinding;
};

export const WORKFLOW_CATALOG: WorkflowEntry[] = [
  {
    id: "qwen21_uc_t2i",
    title: "Qwen-Image-2.1-UC文生图",
    kind: "image",
    execution: "prompt",
    file: "qwen21_uc_t2i.api.json",
    description:
      "Text-to-image with Qwen-Image-2.1-UC. Use when the user wants a new image and has not provided a reference image or inpaint mask. Sampler and scheduler stay on the template unless the caller passes an override.",
    families: ["qwen-image"],
    binding: QWEN_UC_T2I_BINDING,
  },
  {
    id: "qwen21_ausboss_gen_edit",
    title: "Qwen Image 2.1 Generate + Edit (AusBoss)",
    kind: "image",
    execution: "ausboss",
    file: "qwen21_ausboss_gen_edit.api.json",
    description:
      "AusBoss Qwen-Image-2.1 generate or single-image edit. comfy_run fills the prompt text, seed, steps, generate size, and one image. The image is a Comfy name or a local file, which is uploaded first. CFG stays 1, sampler stays euler, scheduler stays simple. No Fast, upscale, auto-prompt, or extra reference images.",
    families: ["qwen-image"],
  },
];

export function findWorkflow(idOrTitle?: string): WorkflowEntry {
  if (!idOrTitle) {
    const only = WORKFLOW_CATALOG[0];
    if (!only) throw new Error("No workflow templates are installed.");
    return only;
  }
  const key = idOrTitle.trim().toLowerCase();
  const match = WORKFLOW_CATALOG.find(
    (item) => item.id.toLowerCase() === key || item.title.toLowerCase() === key,
  );
  if (!match) {
    const known = WORKFLOW_CATALOG.map((item) => `${item.id} (${item.title})`).join(", ");
    throw new Error(`Unknown workflow "${idOrTitle}". Known workflows: ${known}.`);
  }
  return match;
}