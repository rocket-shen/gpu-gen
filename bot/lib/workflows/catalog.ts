export type WorkflowKind = "image" | "video";

/** prompt: qwen21_uc_t2i filler. ausboss: qwen21_ausboss_gen_edit filler. reference: not executed. */
export type WorkflowExecution = "prompt" | "ausboss" | "reference";

export type WorkflowEntry = {
  id: string;
  title: string;
  kind: WorkflowKind;
  execution: WorkflowExecution;
  file: string;
  description: string;
  /** Civitai base-model families this workflow may adopt. */
  families: readonly string[];
};

export const WORKFLOW_CATALOG: WorkflowEntry[] = [
  {
    id: "qwen21_uc_t2i",
    title: "Qwen-Image-2.1-UC文生图",
    kind: "image",
    execution: "prompt",
    file: "qwen21_uc_t2i.api.json",
    description:
      "Text-to-image with Qwen-Image-2.1-UC. Use when the user wants a new image and has not provided a reference image or inpaint mask.",
    families: ["qwen-image"],
  },
  {
    id: "qwen21_ausboss_gen_edit",
    title: "Qwen Image 2.1 Generate + Edit (AusBoss)",
    kind: "image",
    execution: "ausboss",
    file: "qwen21_ausboss_gen_edit.api.json",
    description:
      "AusBoss Qwen-Image-2.1 generate or single-image edit. comfy_run fills the prompt text, seed, steps, generate size, and an existing Comfy image name. CFG stays 1, sampler stays euler, scheduler stays simple. No upload, Fast, upscale, auto-prompt, or extra reference images.",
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