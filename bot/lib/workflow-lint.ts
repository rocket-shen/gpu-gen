import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FieldBind, PromptBinding, WorkflowEntry } from "./workflows/catalog";

export type TemplateNode = {
  class_type?: unknown;
  inputs?: Record<string, unknown>;
};

export type TemplateFacts = {
  classes: string[];
  unets: string[];
  clips: string[];
  vaes: string[];
  loras: string[];
  errors: string[];
};

export function inspectWorkflowEntry(workflow: WorkflowEntry): TemplateFacts {
  const file = join(dirname(fileURLToPath(import.meta.url)), "workflows", workflow.file);
  const prompt = JSON.parse(readFileSync(file, "utf8")) as Record<string, TemplateNode>;
  return inspectTemplate(prompt, workflow.binding);
}

export function inspectTemplate(
  prompt: Record<string, TemplateNode>,
  binding?: PromptBinding,
): TemplateFacts {
  const classes = new Set<string>();
  const unets: string[] = [];
  const clips: string[] = [];
  const vaes: string[] = [];
  const loras: string[] = [];
  const errors: string[] = [];
  for (const [id, node] of Object.entries(prompt)) {
    if (!node || typeof node.class_type !== "string" || !node.class_type) {
      errors.push(`Node ${id} has no class_type.`);
      continue;
    }
    classes.add(node.class_type);
    const inputs = node.inputs ?? {};
    pushName(unets, inputs.unet_name);
    pushName(clips, inputs.clip_name);
    pushName(vaes, inputs.vae_name);
    if (typeof inputs.loras === "string" && inputs.loras.trim()) {
      loras.push(...loraNames(id, inputs.loras, errors));
    }
    pushName(loras, inputs.lora_name);
  }
  if (binding) {
    for (const bind of Object.values(binding) as FieldBind[]) {
      const node = prompt[bind.node];
      if (!node) {
        errors.push(`Binding node ${bind.node} (${bind.classType}.${bind.field}) is missing.`);
        continue;
      }
      if (node.class_type !== bind.classType) {
        errors.push(`Binding node ${bind.node} is ${String(node.class_type)}, expected ${bind.classType}.`);
        continue;
      }
      if (!node.inputs || !(bind.field in node.inputs)) {
        errors.push(`Binding node ${bind.node} has no ${bind.field} input.`);
      }
    }
  }
  return {
    classes: [...classes].sort(),
    unets,
    clips,
    vaes,
    loras,
    errors,
  };
}

export function listedFile(files: string[], name: string): boolean {
  const base = name.split(/[/\\]/).pop() ?? name;
  return files.some(
    (file) => file === name || file === base || file.endsWith(`/${base}`) || file.endsWith(`\\${base}`),
  );
}

function pushName(out: string[], value: unknown): void {
  if (typeof value === "string" && value.trim()) out.push(value.trim());
}

function loraNames(nodeId: string, raw: string, errors: string[]): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    errors.push(`Node ${nodeId} LoRA list is not JSON.`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    errors.push(`Node ${nodeId} LoRA list is not an array.`);
    return [];
  }
  const names: string[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const name = (item as { name?: unknown }).name;
    if (typeof name === "string" && name.trim()) names.push(name.trim());
  }
  return names;
}
