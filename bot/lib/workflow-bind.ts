import { assertGenerationSize, assertSteps } from "./generation-limits";
import { loaderChoices } from "./comfy-inventory";
import type { FieldBind, PromptBinding } from "./workflows/catalog";

export type BoundNode = {
  inputs: Record<string, unknown>;
  class_type: string;
};

export type PromptFill = {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  seed: number;
  steps?: number;
  cfg?: number;
  sampler?: string;
  scheduler?: string;
  textEncoderResolution?: number;
  model?: string;
  textEncoder?: string;
  textEncoderType?: string;
  vae?: string;
};

const OPTION = /^[A-Za-z0-9_.:+-]{1,64}$/;

export function assertOptionToken(value: string, label: "sampler" | "scheduler"): void {
  if (!OPTION.test(value)) {
    throw new Error(`${label} must be a single ComfyUI option name, such as er_sde or beta.`);
  }
}

/** Writes a KSampler-shaped graph from the binding. Sampler and scheduler stay on the template when omitted. Denoise is never written. */
export function applyPromptBinding(
  prompt: Record<string, BoundNode>,
  binding: PromptBinding,
  inputs: PromptFill,
): void {
  write(prompt, binding.prompt, inputs.prompt);
  if (inputs.negativePrompt !== undefined) write(prompt, binding.negativePrompt, inputs.negativePrompt);
  if (inputs.textEncoderResolution !== undefined) {
    write(prompt, binding.textEncoderResolution, inputs.textEncoderResolution);
  }
  if (inputs.width !== undefined) write(prompt, binding.width, inputs.width);
  if (inputs.height !== undefined) write(prompt, binding.height, inputs.height);
  assertGenerationSize(readNumber(prompt, binding.width), readNumber(prompt, binding.height));

  write(prompt, binding.seed, inputs.seed);
  if (inputs.steps !== undefined) write(prompt, binding.steps, inputs.steps);
  if (inputs.cfg !== undefined) write(prompt, binding.cfg, inputs.cfg);
  assertSteps(readNumber(prompt, binding.steps));

  if (inputs.sampler !== undefined) {
    assertOptionToken(inputs.sampler, "sampler");
    write(prompt, binding.sampler, inputs.sampler);
  }
  if (inputs.scheduler !== undefined) {
    assertOptionToken(inputs.scheduler, "scheduler");
    write(prompt, binding.scheduler, inputs.scheduler);
  }

  if (inputs.model !== undefined) write(prompt, binding.model, inputs.model);
  if (inputs.textEncoder !== undefined) write(prompt, binding.textEncoder, inputs.textEncoder);
  if (inputs.textEncoderType !== undefined) write(prompt, binding.textEncoderType, inputs.textEncoderType);
  if (inputs.vae !== undefined) write(prompt, binding.vae, inputs.vae);
}

export function readBoundString(prompt: Record<string, BoundNode>, bind: FieldBind): string {
  const value = boundNode(prompt, bind).inputs[bind.field];
  return typeof value === "string" ? value : String(value ?? "");
}

export function readBoundNumber(prompt: Record<string, BoundNode>, bind: FieldBind): number {
  return readNumber(prompt, bind);
}

export function boundNode(prompt: Record<string, BoundNode>, bind: FieldBind): BoundNode {
  const node = prompt[bind.node];
  if (!node) throw new Error(`Workflow binding node ${bind.node} (${bind.classType}) is missing.`);
  if (node.class_type !== bind.classType) {
    throw new Error(
      `Workflow binding node ${bind.node} is ${node.class_type}, expected ${bind.classType}.`,
    );
  }
  return node;
}

export async function assertInstalledSampler(
  localBaseUrl: string,
  sampler?: string,
  scheduler?: string,
): Promise<void> {
  if (sampler !== undefined) {
    assertOptionToken(sampler, "sampler");
    await assertListed(localBaseUrl, "sampler_name", sampler, "sampler");
  }
  if (scheduler !== undefined) {
    assertOptionToken(scheduler, "scheduler");
    await assertListed(localBaseUrl, "scheduler", scheduler, "scheduler");
  }
}

async function assertListed(
  localBaseUrl: string,
  field: "sampler_name" | "scheduler",
  value: string,
  label: "sampler" | "scheduler",
): Promise<void> {
  const choices = await loaderChoices(localBaseUrl, "KSampler", field);
  if (!choices || choices.length === 0) {
    throw new Error(`ComfyUI did not return KSampler ${field} options, so the ${label} override was not applied.`);
  }
  if (!choices.includes(value)) {
    throw new Error(`${label} "${value}" is not in this ComfyUI KSampler list.`);
  }
}

function write(prompt: Record<string, BoundNode>, bind: FieldBind, value: string | number): void {
  boundNode(prompt, bind).inputs[bind.field] = value;
}

function readNumber(prompt: Record<string, BoundNode>, bind: FieldBind): number {
  const value = boundNode(prompt, bind).inputs[bind.field];
  return typeof value === "number" ? value : Number(value ?? 0);
}
