import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertGenerationSize,
  assertSteps,
  modelAcceptsMomLora,
  MOM_LORA_NAME,
  MOM_LORA_STRENGTH,
  promptTriggersMomLora,
} from "./generation-limits";
import { applyAusbossGenEdit, type AusbossMode } from "./ausboss-gen-edit";
import { findWorkflow, type WorkflowEntry } from "./workflows/catalog";
import { comboOptions } from "./comfy-inventory";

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
  mode?: AusbossMode;
  image?: string;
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
  width: number | null;
  height: number | null;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  seed: number;
  prompt: string;
  negative_prompt: string;
  loras: SavedLoraRef[];
  mode: AusbossMode | null;
  source_image: string | null;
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
const HISTORY_RETRY_LIMIT = 3;

export function buildPromptGraph(
  workflowId: string | undefined,
  inputs: WorkflowInputs,
): {
  workflow: WorkflowEntry;
  prompt: Record<string, PromptNode>;
  seed: number;
  resolved: ResolvedGraph;
  loraNote: string | null;
} {
  const workflow = findWorkflow(workflowId);
  if (workflow.execution === "reference") {
    throw new Error(
      `Workflow ${workflow.id} is registered for inspection only. comfy_run fills qwen21_uc_t2i and qwen21_ausboss_gen_edit only.`,
    );
  }
  const templatePath = join(
    dirname(fileURLToPath(import.meta.url)),
    "workflows",
    workflow.file,
  );
  const prompt = JSON.parse(readFileSync(templatePath, "utf8")) as Record<string, PromptNode>;
  const seed = inputs.seed ?? randomSeed();
  if (workflow.execution === "ausboss") {
    return fillAusboss(workflow, prompt, inputs, seed);
  }
  if (inputs.mode !== undefined || inputs.image !== undefined) {
    throw new Error('mode and image belong to workflow qwen21_ausboss_gen_edit.');
  }
  const loraNote = applyInputs(prompt, { ...inputs, seed });
  return { workflow, prompt, seed, resolved: resolveGraph(prompt), loraNote };
}

function fillAusboss(
  workflow: WorkflowEntry,
  prompt: Record<string, PromptNode>,
  inputs: WorkflowInputs,
  seed: number,
): {
  workflow: WorkflowEntry;
  prompt: Record<string, PromptNode>;
  seed: number;
  resolved: ResolvedGraph;
  loraNote: string | null;
} {
  const replaceLoras = inputs.disableLora === true || !!inputs.lora || (inputs.loras?.length ?? 0) > 0;
  let lorasJson: string | undefined;
  let overrideNote: string | null = null;
  if (replaceLoras) {
    const current = prompt["10"];
    const modelName =
      inputs.model ??
      (current && typeof current.inputs.unet_name === "string" ? current.inputs.unet_name : "");
    const replaced = nextLoras({ ...inputs, seed }, modelName);
    lorasJson = JSON.stringify(replaced.loras);
    overrideNote = replaced.note;
  }
  const filled = applyAusbossGenEdit(prompt, { ...inputs, seed, lorasJson });
  const loraNode = prompt["11"];
  return {
    workflow,
    prompt,
    seed,
    loraNote: replaceLoras ? overrideNote : filled.loraNote,
    resolved: {
      model: filled.model,
      text_encoder: filled.text_encoder,
      text_encoder_type: filled.text_encoder_type,
      vae: filled.vae,
      text_encoder_resolution: filled.text_encoder_resolution,
      width: filled.width,
      height: filled.height,
      steps: filled.steps,
      cfg: filled.cfg,
      sampler: filled.sampler,
      scheduler: filled.scheduler,
      seed: filled.seed,
      prompt: filled.prompt,
      negative_prompt: filled.negative_prompt,
      loras: parseSavedLoras(loraNode?.inputs.loras),
      mode: filled.mode,
      source_image: filled.source_image,
    },
  };
}

export async function runPromptJob(
  localBaseUrl: string,
  prompt: Record<string, PromptNode>,
  outputDir: string,
  options?: { timeoutMs?: number },
): Promise<SavedImage[]> {
  const promptId = await submitPrompt(localBaseUrl, prompt);
  try {
    const entry = await waitForHistory(
      localBaseUrl,
      promptId,
      options?.timeoutMs ?? JOB_TIMEOUT_MS,
    );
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
  } catch (error) {
    const released = await releaseGpuJob(localBaseUrl, promptId);
    if (error instanceof Error && error.name === "ComfyJobTimeout") {
      error.message = released
        ? `${error.message} The job was interrupted and removed from the queue.`
        : `${error.message} Stopping it and removing it from the queue failed.`;
    }
    throw error;
  }
}

export async function listLoaderChoices(localBaseUrl: string): Promise<{
  models: string[];
  text_encoders: string[];
  vaes: string[];
  loras: string[];
}> {
  const [models, text_encoders, vaes, loras] = await Promise.all([
    objectInfoChoices(localBaseUrl, "UNETLoader", "unet_name"),
    objectInfoChoices(localBaseUrl, "CLIPLoader", "clip_name"),
    objectInfoChoices(localBaseUrl, "VAELoader", "vae_name"),
    loraChoices(localBaseUrl),
  ]);
  return { models, text_encoders, vaes, loras };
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
    mode: null,
    source_image: null,
  };
}

function applyInputs(prompt: Record<string, PromptNode>, inputs: WorkflowInputs & { seed: number }): string | null {
  const text = findNode(prompt, "TextEncodeQwenImage21");
  text.inputs.prompt = inputs.prompt;
  if (inputs.negativePrompt !== undefined) text.inputs.negative_prompt = inputs.negativePrompt;
  if (inputs.textEncoderResolution !== undefined) text.inputs.resolution = inputs.textEncoderResolution;

  const latent = findNode(prompt, "EmptyLatentImage");
  if (inputs.width !== undefined) latent.inputs.width = inputs.width;
  if (inputs.height !== undefined) latent.inputs.height = inputs.height;
  assertGenerationSize(numberInput(latent, "width"), numberInput(latent, "height"));

  const sampler = findNode(prompt, "KSampler");
  sampler.inputs.seed = inputs.seed;
  if (inputs.steps !== undefined) sampler.inputs.steps = inputs.steps;
  if (inputs.cfg !== undefined) sampler.inputs.cfg = inputs.cfg;
  assertSteps(numberInput(sampler, "steps"));

  if (inputs.model) findNode(prompt, "UNETLoader").inputs.unet_name = inputs.model;

  const clip = findNode(prompt, "CLIPLoader");
  if (inputs.textEncoder) clip.inputs.clip_name = inputs.textEncoder;
  if (inputs.textEncoderType) clip.inputs.type = inputs.textEncoderType;

  if (inputs.vae) findNode(prompt, "VAELoader").inputs.vae_name = inputs.vae;

  const modelName = stringInput(findNode(prompt, "UNETLoader"), "unet_name");
  const lora = findNode(prompt, "AUSBOSS_NODES_LoraLoader");
  const resolved = nextLoras(inputs, modelName);
  lora.inputs.loras = JSON.stringify(resolved.loras);
  return resolved.note;
}

function nextLoras(
  inputs: WorkflowInputs,
  modelName: string,
): { loras: unknown[]; note: string | null } {
  if (inputs.disableLora) return { loras: [], note: null };
  if (inputs.loras && inputs.loras.length > 0) {
    return {
      loras: inputs.loras.map((lora, i) => ({
        id: `lora${i + 1}`,
        name: lora.name,
        strength: lora.strength,
        strength_clip: lora.strengthClip ?? lora.strength,
        enabled: true,
        triggers: "",
      })),
      note: null,
    };
  }
  if (inputs.lora) {
    const strength = inputs.loraStrength ?? 0.8;
    return {
      loras: [
        {
          id: "lora1",
          name: inputs.lora,
          strength,
          strength_clip: strength,
          enabled: true,
          triggers: "",
        },
      ],
      note: null,
    };
  }
  if (!promptTriggersMomLora(inputs.prompt)) return { loras: [], note: null };
  if (!modelAcceptsMomLora(modelName)) {
    return {
      loras: [],
      note: `Skipped ${MOM_LORA_NAME} because the base model is not Qwen-Image-2.1.`,
    };
  }
  return {
    loras: [
      {
        id: "lora1",
        name: MOM_LORA_NAME,
        strength: MOM_LORA_STRENGTH,
        strength_clip: MOM_LORA_STRENGTH,
        enabled: true,
        triggers: "",
      },
    ],
    note: `Added ${MOM_LORA_NAME} at strength ${MOM_LORA_STRENGTH} because the prompt contains the word mom.`,
  };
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

async function loraChoices(localBaseUrl: string): Promise<string[]> {
  let fromNode: string[] = [];
  try {
    fromNode = await objectInfoChoices(localBaseUrl, "LoraLoader", "lora_name");
  } catch {
    fromNode = [];
  }
  if (fromNode.length > 0) return uniqueNames(fromNode);
  try {
    return uniqueNames(await modelFolderChoices(localBaseUrl, "loras"));
  } catch {
    return uniqueNames(fromNode);
  }
}

async function modelFolderChoices(localBaseUrl: string, folder: string): Promise<string[]> {
  const response = await fetch(`${localBaseUrl}/models/${folder}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`ComfyUI /models/${folder} returned HTTP ${response.status}.`);
  }
  const data = (await response.json()) as unknown;
  return Array.isArray(data) ? data.map((item) => String(item)) : [];
}

function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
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
  return comboOptions(widget);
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
  const body = asRecord(await readJsonBody(response, "ComfyUI /prompt"));
  const nodeErrors = asRecord(body.node_errors);
  if (!response.ok || Object.keys(nodeErrors).length > 0) {
    throw new Error(
      `ComfyUI rejected the prompt (HTTP ${response.status}): ${JSON.stringify(body.error ?? (Object.keys(nodeErrors).length > 0 ? nodeErrors : body))}`,
    );
  }
  if (typeof body.prompt_id !== "string" || !body.prompt_id) {
    throw new Error("ComfyUI did not return a prompt_id.");
  }
  return body.prompt_id;
}

type HistoryRead =
  | { kind: "pending" }
  | { kind: "done"; entry: HistoryEntry }
  | { kind: "terminal"; message: string }
  | { kind: "retry"; message: string };

async function waitForHistory(
  localBaseUrl: string,
  promptId: string,
  timeoutMs: number,
): Promise<HistoryEntry> {
  const started = Date.now();
  let failures = 0;
  while (Date.now() - started < timeoutMs) {
    const read = await readHistoryEntry(localBaseUrl, promptId);
    if (read.kind === "done") return read.entry;
    if (read.kind === "terminal") throw new Error(read.message);
    if (read.kind === "retry") {
      failures += 1;
      if (failures >= HISTORY_RETRY_LIMIT) {
        throw new Error(
          `ComfyUI /history failed ${failures} times. Last error: ${read.message}`,
        );
      }
    } else {
      failures = 0;
    }
    await delay(POLL_MS);
  }
  const error = new Error(`Timed out waiting for ComfyUI job ${promptId}.`);
  error.name = "ComfyJobTimeout";
  throw error;
}

async function readHistoryEntry(localBaseUrl: string, promptId: string): Promise<HistoryRead> {
  try {
    const response = await fetch(`${localBaseUrl}/history/${promptId}`, {
      signal: AbortSignal.timeout(8_000),
    });
    const body = await readJsonBody(response, "ComfyUI /history");
    if (!response.ok) {
      return { kind: "retry", message: `ComfyUI /history returned HTTP ${response.status}.` };
    }
    const data = asRecord(body);
    const entry = data[promptId];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { kind: "pending" };
    const history = entry as HistoryEntry;
    if (history.status?.status_str === "error") {
      return {
        kind: "terminal",
        message: `ComfyUI job failed: ${JSON.stringify(history.status.messages ?? history.status)}`,
      };
    }
    if (collectImages(history).length > 0) return { kind: "done", entry: history };
    if (history.status?.completed) {
      return {
        kind: "terminal",
        message: "ComfyUI marked the job completed, but no images were produced.",
      };
    }
    return { kind: "pending" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "retry", message };
  }
}

async function releaseGpuJob(localBaseUrl: string, promptId: string): Promise<boolean> {
  const deleted = await postIgnore(`${localBaseUrl}/queue`, { delete: [promptId] });
  const interrupted =
    (await postIgnore(`${localBaseUrl}/interrupt`, { prompt_id: promptId })) ||
    (await postIgnore(`${localBaseUrl}/interrupt`, {}));
  return deleted || interrupted;
}

async function postIgnore(url: string, body: unknown): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function readJsonBody(response: Response, label: string): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    const snippet = text.replace(/\s+/g, " ").trim().slice(0, 300);
    throw new Error(`${label} returned HTTP ${response.status} with a non-JSON body: ${snippet}`);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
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