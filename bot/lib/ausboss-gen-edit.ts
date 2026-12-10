import {
  assertGenerationSize,
  assertSteps,
  modelAcceptsMomLora,
  MOM_LORA_NAME,
  MOM_LORA_STRENGTH,
  promptTriggersMomLora,
} from "./generation-limits";

export type AusbossMode = "generate" | "edit";

type PromptNode = {
  class_type: string;
  inputs: Record<string, unknown>;
};

const CONSISTENCY_LORA = "qwen-image-2.1-consistency.safetensors";

const NODE = {
  text: ["3", "AUSBOSS_NODES_Text"],
  seed: ["4", "AUSBOSS_NODES_Seed"],
  resolution: ["5", "AUSBOSS_NODES_Resolution"],
  image: ["6", "AUSBOSS_NODES_ImageCropRotatePad"],
  clip: ["8", "CLIPLoader"],
  vae: ["9", "VAELoader"],
  unet: ["10", "UNETLoader"],
  lora: ["11", "AUSBOSS_NODES_LoraLoader"],
  compare: ["54", "AUSBOSS_NODES_Compare"],
  steps: ["68", "AUSBOSS_NODES_Integer"],
  encoder: ["39:24", "TextEncodeQwenImage21"],
  sizeSwitch: ["39:25", "ComfySwitchNode"],
  samplerSelect: ["39:28", "KSamplerSelect"],
  sampler: ["39:29", "SamplerCustom"],
  scheduler: ["39:64", "BasicScheduler"],
  fastSwitch: ["39:66", "ComfySwitchNode"],
  resizeSwitch: ["39:222", "ComfySwitchNode"],
  upscaleSwitch: ["39:231", "ComfySwitchNode"],
  editSwitch: ["41:21", "ComfySwitchNode"],
  autoPromptSwitch: ["41:220", "ComfySwitchNode"],
} as const;

export type AusbossFillInput = {
  prompt: string;
  negativePrompt?: string;
  seed: number;
  steps?: number;
  width?: number;
  height?: number;
  mode?: AusbossMode;
  image?: string;
  model?: string;
  textEncoder?: string;
  textEncoderType?: string;
  vae?: string;
  cfg?: number;
  textEncoderResolution?: number;
  sampler?: string;
  scheduler?: string;
  /** Replaces the template LoRA list. Template toggles are skipped. */
  lorasJson?: string;
};

export type AusbossResolved = {
  mode: AusbossMode;
  source_image: string | null;
  model: string;
  text_encoder: string;
  text_encoder_type: string;
  vae: string;
  text_encoder_resolution: number;
  width: number | null;
  height: number | null;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  seed: number;
  prompt: string;
  negative_prompt: string;
  loraNote: string | null;
};

export function assertAusbossRequest<T extends {
  mode?: AusbossMode;
  image?: string;
  width?: number;
  height?: number;
  cfg?: number;
  textEncoderResolution?: number;
  sampler?: string;
  scheduler?: string;
}>(input: T): asserts input is T & { mode: AusbossMode } {
  if (input.mode !== "generate" && input.mode !== "edit") {
    throw new Error('Workflow qwen21_ausboss_gen_edit requires mode "generate" or "edit".');
  }
  if (input.cfg !== undefined) {
    throw new Error("Workflow qwen21_ausboss_gen_edit keeps CFG 1. Do not pass cfg.");
  }
  if (input.sampler !== undefined || input.scheduler !== undefined) {
    throw new Error("Workflow qwen21_ausboss_gen_edit keeps euler and simple. Do not pass sampler or scheduler.");
  }
  if (input.textEncoderResolution !== undefined) {
    throw new Error("Workflow qwen21_ausboss_gen_edit keeps the template text-encoder resolution. Do not pass text_encoder_resolution.");
  }
  if (input.mode === "edit") {
    if (input.width !== undefined || input.height !== undefined) {
      throw new Error("Edit mode follows the source image size. Do not pass width or height.");
    }
    acceptImageRef(input.image);
    return;
  }
  if (input.image !== undefined) {
    throw new Error('Generate mode does not take image. Use mode "edit" to change a picture already on ComfyUI.');
  }
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const SECRET_NAME = /^(ssh|civitai|hf)\.env$/i;

/** A Comfy combo name, or a local path that comfy_run uploads before filling the graph. */
export type ImageRef = { kind: "comfy"; name: string } | { kind: "local"; path: string };

export function acceptImageRef(value: string | undefined): ImageRef {
  if (!value || !value.trim()) {
    throw new Error(
      'Edit mode requires image: a ComfyUI name such as "photo.png [input]", or a local image path to upload.',
    );
  }
  const trimmed = value.trim();
  if (/ \[(input|output|temp)\]$/i.test(trimmed)) {
    return { kind: "comfy", name: parseComfyImageName(trimmed) };
  }
  return { kind: "local", path: localImageCandidate(trimmed) };
}

/** Path shape only. Existence, size, and the state-directory jail are checked at upload. */
export function localImageCandidate(value: string): string {
  const path = value.trim();
  const looksPath =
    /^[a-zA-Z]:[\\/]/.test(path) ||
    path.startsWith("\\\\") ||
    path.startsWith("/") ||
    path.startsWith("./") ||
    path.startsWith(".\\") ||
    path.includes("/") ||
    path.includes("\\");
  if (!looksPath) {
    throw new Error(
      'image must be a ComfyUI name such as "photo.png [input]" or a local image path. A bare filename is not uploaded.',
    );
  }
  if (path.includes("\0")) throw new Error("image path contains a null character.");
  const base = path.split(/[/\\]/).pop() ?? "";
  if (
    !base ||
    base === "." ||
    base === ".." ||
    SECRET_NAME.test(base) ||
    /\.env$/i.test(base) ||
    /\.(pem|key)$/i.test(base)
  ) {
    throw new Error("Refusing to upload this file.");
  }
  if (!IMAGE_EXT.test(base)) {
    throw new Error("A local image must be png, jpg, jpeg, webp, gif, or bmp.");
  }
  return path;
}

/** Comfy image combo, for example `photo.png [input]`. Local files are uploaded before this parser runs. */
export function parseComfyImageName(value: string | undefined): string {
  if (!value || !value.trim()) {
    throw new Error('Edit mode requires image, a ComfyUI image name such as "photo.png [input]" or "photo.png [output]". Nothing is uploaded.');
  }
  const match = /^(.+) \[(input|output|temp)\]$/i.exec(value.trim());
  const name = match?.[1];
  const folder = match?.[2];
  if (!name || !folder || /[\\/\0\r\n]/.test(name) || name.includes("..") || !/\.(png|jpe?g|webp|gif|bmp)$/i.test(name)) {
    throw new Error('image must be a ComfyUI image name such as "photo.png [input]" or "photo.png [output]", with no path.');
  }
  return `${name} [${folder.toLowerCase()}]`;
}

export function applyAusbossGenEdit(
  prompt: Record<string, PromptNode>,
  inputs: AusbossFillInput,
): AusbossResolved {
  assertAusbossRequest(inputs);
  const edit = inputs.mode === "edit";
  const text = node(prompt, "text");
  if (typeof text.inputs.text !== "string") {
    throw new Error("Prompt text node 3 is not a plain string.");
  }
  text.inputs.text = inputs.prompt;

  const encoder = node(prompt, "encoder");
  if (inputs.negativePrompt !== undefined) encoder.inputs.negative_prompt = inputs.negativePrompt;
  if (edit) {
    if (!isLink(encoder.inputs["images.image_1"], "230:225", 0)) {
      throw new Error("Edit encoder image 1 is not wired to the scaled source image.");
    }
  } else {
    for (const key of Object.keys(encoder.inputs)) {
      if (key.startsWith("images.")) delete encoder.inputs[key];
    }
  }

  const seedNode = node(prompt, "seed");
  if (typeof seedNode.inputs.seed !== "number") {
    throw new Error("Seed node 4 is not a plain number.");
  }
  seedNode.inputs.seed = inputs.seed;

  const stepsNode = node(prompt, "steps");
  if (inputs.steps !== undefined) stepsNode.inputs.value = inputs.steps;
  if (typeof stepsNode.inputs.value !== "number") {
    throw new Error("Steps node 68 is not a plain number.");
  }
  assertSteps(stepsNode.inputs.value);

  const resolution = node(prompt, "resolution");
  if (!edit) {
    if (inputs.width !== undefined) resolution.inputs.width = inputs.width;
    if (inputs.height !== undefined) resolution.inputs.height = inputs.height;
    assertGenerationSize(numberField(resolution, "width"), numberField(resolution, "height"));
  }

  const imageNode = node(prompt, "image");
  const sourceImage = edit ? parseComfyImageName(inputs.image) : null;
  if (sourceImage) imageNode.inputs.image = sourceImage;

  setSwitch(node(prompt, "sizeSwitch"), edit);
  setSwitch(node(prompt, "resizeSwitch"), edit);
  setSwitch(node(prompt, "editSwitch"), edit);
  setSwitch(node(prompt, "upscaleSwitch"), false);
  setSwitch(node(prompt, "fastSwitch"), false);
  const autoPrompt = node(prompt, "autoPromptSwitch");
  setSwitch(autoPrompt, false);
  if (!isLink(autoPrompt.inputs.on_false, "3", 0)) {
    throw new Error("Auto-prompt switch is not wired back to the prompt text node.");
  }
  if (!isLink(node(prompt, "fastSwitch").inputs.on_false, "39:64", 0)) {
    throw new Error("Fast switch is not wired to the full scheduler.");
  }

  if (!edit) {
    node(prompt, "compare");
    delete prompt[compareId()];
  }

  if (inputs.model) node(prompt, "unet").inputs.unet_name = inputs.model;
  const clip = node(prompt, "clip");
  if (inputs.textEncoder) clip.inputs.clip_name = inputs.textEncoder;
  if (inputs.textEncoderType) clip.inputs.type = inputs.textEncoderType;
  if (inputs.vae) node(prompt, "vae").inputs.vae_name = inputs.vae;

  const modelName = stringField(node(prompt, "unet"), "unet_name");
  const lora = node(prompt, "lora");
  let loraNote: string | null = null;
  if (inputs.lorasJson !== undefined) {
    lora.inputs.loras = inputs.lorasJson;
  } else {
    const adjusted = adjustTemplateLoras(stringField(lora, "loras"), inputs.mode, inputs.prompt, modelName);
    lora.inputs.loras = adjusted.json;
    loraNote = adjusted.note;
  }

  return {
    mode: inputs.mode,
    source_image: sourceImage,
    model: modelName,
    text_encoder: stringField(clip, "clip_name"),
    text_encoder_type: stringField(clip, "type"),
    vae: stringField(node(prompt, "vae"), "vae_name"),
    text_encoder_resolution: numberField(encoder, "resolution"),
    width: edit ? null : numberField(resolution, "width"),
    height: edit ? null : numberField(resolution, "height"),
    steps: numberField(stepsNode, "value"),
    cfg: numberField(node(prompt, "sampler"), "cfg"),
    sampler: stringField(node(prompt, "samplerSelect"), "sampler_name"),
    scheduler: stringField(node(prompt, "scheduler"), "scheduler"),
    seed: numberField(seedNode, "seed"),
    prompt: stringField(text, "text"),
    negative_prompt: stringField(encoder, "negative_prompt"),
    loraNote,
  };
}

function adjustTemplateLoras(
  raw: string,
  mode: AusbossMode,
  prompt: string,
  modelName: string,
): { json: string; note: string | null } {
  let list: Array<Record<string, unknown>>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("not an array");
    list = parsed.filter((item): item is Record<string, unknown> => !!item && typeof item === "object");
  } catch {
    throw new Error("LoRA list on node 11 is not JSON.");
  }
  const consistency = list.find((item) => item.name === CONSISTENCY_LORA);
  if (!consistency) {
    throw new Error(`Template LoRA list is missing ${CONSISTENCY_LORA}.`);
  }
  consistency.enabled = mode === "edit";

  const wantsMom = promptTriggersMomLora(prompt) && modelAcceptsMomLora(modelName);
  const mom = list.find((item) => item.name === MOM_LORA_NAME);
  let note: string | null = null;
  if (wantsMom) {
    if (!mom) {
      list.push({
        id: "lora-mom",
        name: MOM_LORA_NAME,
        strength: MOM_LORA_STRENGTH,
        strength_clip: MOM_LORA_STRENGTH,
        enabled: true,
        triggers: "",
      });
      note = `Added ${MOM_LORA_NAME} at strength ${MOM_LORA_STRENGTH} because the prompt contains the word mom.`;
    } else if (mom.enabled !== true) {
      mom.enabled = true;
      mom.strength = MOM_LORA_STRENGTH;
      mom.strength_clip = MOM_LORA_STRENGTH;
      note = `Added ${MOM_LORA_NAME} at strength ${MOM_LORA_STRENGTH} because the prompt contains the word mom.`;
    }
  } else if (mom && mom.enabled !== false) {
    mom.enabled = false;
  }
  return { json: JSON.stringify(list), note };
}

function node(prompt: Record<string, PromptNode>, key: keyof typeof NODE): PromptNode {
  const [id, classType] = NODE[key];
  const found = prompt[id];
  if (!found || found.class_type !== classType) {
    throw new Error(`Workflow node ${id} is not ${classType}.`);
  }
  return found;
}

function compareId(): string {
  return NODE.compare[0];
}

function setSwitch(target: PromptNode, value: boolean): void {
  if (typeof target.inputs.switch !== "boolean") {
    throw new Error(`Switch ${target.class_type} has no boolean switch input.`);
  }
  target.inputs.switch = value;
}

function isLink(value: unknown, id: string, output: number): boolean {
  return Array.isArray(value) && value.length === 2 && String(value[0]) === id && value[1] === output;
}

function stringField(target: PromptNode, key: string): string {
  const value = target.inputs[key];
  if (typeof value !== "string") throw new Error(`Node ${target.class_type} input ${key} is not a string.`);
  return value;
}

function numberField(target: PromptNode, key: string): number {
  const value = target.inputs[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Node ${target.class_type} input ${key} is not a number.`);
  }
  return value;
}
