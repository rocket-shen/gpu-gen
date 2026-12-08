export type WorkflowKind = "image" | "video";

export type WorkflowEntry = {
  id: string;
  title: string;
  kind: WorkflowKind;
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
    file: "qwen21_uc_t2i.api.json",
    description:
      "Text-to-image with Qwen-Image-2.1-UC. Use when the user wants a new image and has not provided a reference image or inpaint mask.",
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