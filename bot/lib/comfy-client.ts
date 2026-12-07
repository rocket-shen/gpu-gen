import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findWorkflow, type WorkflowEntry } from "./workflows/catalog";

export type WorkflowInputs = {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfg?: number;
  model?: string;
  textEncoder?: string;
  textEncoderType?: string;
  textEncoderResolution?: number;
  vae?: string;
  lora?: string;
  loraStrength?: number;
  loras?: Array<{ name: string; strength: number; strengthClip?: number }>;
  disableLora?: boolean;
};

export type SavedLoraRef = {
  name: string;
  strength: number;
  strength_clip?: number;
};

export type ResolvedGraph = {
  model: string;
  text_encoder: string;
  text_encoder_type: string;
  vae: string;
  text_encoder_resolution: number;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  seed: number;
  prompt: string;
  negative_prompt: string;
  loras: SavedLoraRef[];
};

export type SavedImage = {
  filename: string;
  localPath: string;
};

type PromptNode = {
  inputs: Record<string, unknown>;
  class_type: string;
  _meta?: { title?: string };
};

type HistoryEntry = {
  status?: { status_str?: string; completed?: boolean; messages?: unknown };
  outputs?: Record<string, { images?: Array<{ filename?: string; subfolder?: string; type?: string }> }>;
};

const POLL_MS = 1_000;
const JOB_TIMEOUT_MS = 600_000;

export function buildPromptGraph(
  workflowId: string | undefined,
  inputs: WorkflowInputs,
): {
  workflow: WorkflowEntry;
  prompt: Record<string, PromptNode>;
  seed: number;
  resolved: ResolvedGraph;
} {
  const workflow = findWorkflow(workflowId);
  const templatePath = join(
    dirname(fileURLToPath(import.meta.url)),
    "workflows",
    workflow.file,
  );
  const prompt = JSON.parse(readFileSync(templatePath, "utf8")) as Record<string, PromptNode>;
  const seed = inputs.seed ?? randomSeed();
  applyInputs(prompt, { ...inputs, seed });
  return { workflow, prompt, seed, resolved: resolveGraph(prompt) };
}

export async function runPromptJob(
  localBaseUrl: string,
  prompt: Record<string, PromptNode>,
  outputDir: string,
): Promise<SavedImage[]> {
  const promptId = await submitPrompt(localBaseUrl, prompt);
  const entry = await waitForHistory(localBaseUrl, promptId);
  const images = collectImages(entry);
  if (images.length === 0) {
    throw new Error("ComfyUI finished, but no output images were found.");
  }
  mkdirSync(outputDir, { recursive: true });
  const saved: SavedImage[] = [];
  for (const image of images) {
    const buffer = await downloadImage(localBaseUrl, image);
    const localPath = join(outputDir, image.filename);
    writeFileSync(localPath, buffer);
    saved.push({ filename: image.filename, localPath });
  }
  return saved;
}

export async function listLoaderChoices(localBaseUrl: string): Promise<{
  models: string[];
  text_encoders: string[];
  vaes: string[];
}> {
  const [models, text_encoders, vaes] = await Promise.all([
    objectInfoChoices(localBaseUrl, "UNETLoader", "unet_name"),
    objectInfoChoices(localBaseUrl, "CLIPLoader", "clip_name"),
    objectInfoChoices(localBaseUrl, "VAELoader", "vae_name"),
  ]);
  return { models, text_encoders, vaes };
}

export function resolveGraph(prompt: Record<string, PromptNode>): ResolvedGraph {
  const unet = findNode(prompt, "UNETLoader");
  const clip = findNode(prompt, "CLIPLoader");
  const vae = findNode(prompt, "VAELoader");
  const text = findNode(prompt, "TextEncodeQwenImage21");
  const latent = findNode(prompt, "EmptyLatentImage");
  const sampler = findNode(prompt, "KSampler");
  return {
    model: stringInput(unet, "unet_name"),
    text_encoder: stringInput(clip, "clip_name"),
    text_encoder_type: stringInput(clip, "type"),
    vae: stringInput(vae, "vae_name"),
    text_encoder_resolution: numberInput(text, "resolution"),
    width: numberInput(latent, "width"),
    height: numberInput(latent, "height"),
    steps: numberInput(sampler, "steps"),
    cfg: numberInput(sampler, "cfg"),
    sampler: stringInput(sampler, "sampler_name"),
    scheduler: stringInput(sampler, "scheduler"),
    seed: numberInput(sampler, "seed"),
    prompt: stringInput(text, "prompt"),
    negative_prompt: stringInput(text, "negative_prompt"),
    loras: parseSavedLoras(findNode(prompt, "AUSBOSS_NODES_LoraLoader").inputs.loras),
  };
}

function applyInputs(prompt: Record<string, PromptNode>, inputs: WorkflowInputs & { seed: number }): void {
  const text = findNode(prompt, "TextEncodeQwenImage21");
  text.inputs.prompt = inputs.prompt;
  if (inputs.negativePrompt !== undefined) text.inputs.negative_prompt = inputs.negativePrompt;
  if (inputs.textEncoderResolution !== undefined) text.inputs.resolution = inputs.textEncoderResolution;

  const latent = findNode(prompt, "EmptyLatentImage");
  if (inputs.width !== undefined) latent.inputs.width = inputs.width;
  if (inputs.height !== undefined) latent.inputs.height = inputs.height;

  const sampler = findNode(prompt, "KSampler");
  sampler.inputs.seed = inputs.seed;
  if (inputs.steps !== undefined) sampler.inputs.steps = inputs.steps;
  if (inputs.cfg !== undefined) sampler.inputs.cfg = inputs.cfg;

  if (inputs.model) findNode(prompt, "UNETLoader").inputs.unet_name = inputs.model;

  const clip = findNode(prompt, "CLIPLoader");
  if (inputs.textEncoder) clip.inputs.clip_name = inputs.textEncoder;
  if (inputs.textEncoderType) clip.inputs.type = inputs.textEncoderType;

  if (inputs.vae) findNode(prompt, "VAELoader").inputs.vae_name = inputs.vae;

  const lora = findNode(prompt, "AUSBOSS_NODES_LoraLoader");
  lora.inputs.loras = JSON.stringify(nextLoras(lora.inputs.loras, inputs));
}

function nextLoras(raw: unknown, inputs: WorkflowInputs): unknown[] {
  const current: Array<Record<string, unknown>> = JSON.parse(
    typeof raw === "string" && raw.trim() ? raw : "[]",
  );
  if (inputs.disableLora) return [];
  if (inputs.loras && inputs.loras.length > 0) {
    return inputs.loras.map((lora, i) => ({
      id: `lora${i + 1}`,
      name: lora.name,
      strength: lora.strength,
      strength_clip: lora.strengthClip ?? lora.strength,
      enabled: true,
      triggers: "",
    }));
  }
  const item = current[0] ?? {
    id: "lora1",
    name: "",
    strength: 0.8,
    strength_clip: 0.8,
    enabled: true,
    triggers: "",
  };
  if (inputs.lora) item.name = inputs.lora;
  if (inputs.loraStrength !== undefined) {
    item.strength = inputs.loraStrength;
    item.strength_clip = inputs.loraStrength;
  }
  item.enabled = true;
  if (!item.name) return [];
  return [item];
}

function parseSavedLoras(raw: unknown): SavedLoraRef[] {
  try {
    const current: Array<Record<string, unknown>> = JSON.parse(
      typeof raw === "string" && raw.trim() ? raw : "[]",
    );
    return current
      .filter((item) => item && item.enabled !== false && typeof item.name === "string" && item.name)
      .map((item) => ({
        name: String(item.name),
        strength: Number(item.strength ?? 0),
        strength_clip: item.strength_clip === undefined ? undefined : Number(item.strength_clip),
      }));
  } catch {
    return [];
  }
}

function findNode(prompt: Record<string, PromptNode>, classType: string): PromptNode {
  const node = Object.values(prompt).find((item) => item.class_type === classType);
  if (!node) throw new Error(`Workflow is missing a ${classType} node.`);
  return node;
}

function stringInput(node: PromptNode, key: string): string {
  const value = node.inputs[key];
  return typeof value === "string" ? value : String(value ?? "");
}

function numberInput(node: PromptNode, key: string): number {
  const value = node.inputs[key];
  return typeof value === "number" ? value : Number(value ?? 0);
}

async function objectInfoChoices(localBaseUrl: string, classType: string, inputName: string): Promise<string[]> {
  const response = await fetch(`${localBaseUrl}/object_info/${classType}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`ComfyUI /object_info/${classType} returned HTTP ${response.status}.`);
  }
  const data = (await response.json()) as Record<string, { input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> } }>;
  const node = data[classType]?.input;
  const widget = node?.required?.[inputName] ?? node?.optional?.[inputName];
  const values = Array.isArray(widget) ? widget[0] : [];
  return Array.isArray(values) ? values.map((item) => String(item)) : [];
}

async function submitPrompt(
  localBaseUrl: string,
  prompt: Record<string, PromptNode>,
): Promise<string> {
  const response = await fetch(`${localBaseUrl}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, client_id: "gpu-gen" }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json()) as {
    prompt_id?: string;
    node_errors?: Record<string, unknown>;
    error?: unknown;
  };
  const nodeErrors = body.node_errors ?? {};
  if (!response.ok || Object.keys(nodeErrors).length > 0) {
    throw new Error(
      `ComfyUI rejected the prompt: ${JSON.stringify(body.error ?? (Object.keys(nodeErrors).length > 0 ? nodeErrors : body))}`,
    );
  }
  if (!body.prompt_id) throw new Error("ComfyUI did not return a prompt_id.");
  return body.prompt_id;
}

async function waitForHistory(localBaseUrl: string, promptId: string): Promise<HistoryEntry> {
  const started = Date.now();
  while (Date.now() - started < JOB_TIMEOUT_MS) {
    const response = await fetch(`${localBaseUrl}/history/${promptId}`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      throw new Error(`ComfyUI /history returned HTTP ${response.status}.`);
    }
    const data = (await response.json()) as Record<string, HistoryEntry>;
    const entry = data[promptId];
    if (entry?.status?.status_str === "error") {
      throw new Error(`ComfyUI job failed: ${JSON.stringify(entry.status.messages ?? entry.status)}`);
    }
    if (entry && collectImages(entry).length > 0) return entry;
    if (entry?.status?.completed && collectImages(entry).length === 0) {
      throw new Error("ComfyUI marked the job completed, but no images were produced.");
    }
    await delay(POLL_MS);
  }
  throw new Error(`Timed out waiting for ComfyUI job ${promptId}.`);
}

function collectImages(entry: HistoryEntry): Array<{ filename: string; subfolder: string; type: string }> {
  const out: Array<{ filename: string; subfolder: string; type: string }> = [];
  for (const node of Object.values(entry.outputs ?? {})) {
    for (const image of node.images ?? []) {
      if (!image.filename) continue;
      out.push({
        filename: image.filename,
        subfolder: image.subfolder ?? "",
        type: image.type ?? "output",
      });
    }
  }
  return out;
}

async function downloadImage(
  localBaseUrl: string,
  image: { filename: string; subfolder: string; type: string },
): Promise<Buffer> {
  const url = new URL("/view", localBaseUrl);
  url.searchParams.set("filename", image.filename);
  url.searchParams.set("subfolder", image.subfolder);
  url.searchParams.set("type", image.type);
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) {
    throw new Error(`Failed to download ${image.filename}: HTTP ${response.status}.`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function randomSeed(): number {
  return Math.floor(Math.random() * 1e15);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}