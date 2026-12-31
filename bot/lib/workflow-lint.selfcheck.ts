import { inspectWorkflowEntry } from "./workflow-lint";
import { findWorkflow } from "./workflows/catalog";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

const t2i = inspectWorkflowEntry(findWorkflow("qwen21_uc_t2i"));
assert(t2i.errors.length === 0, `t2i binding errors: ${t2i.errors.join("; ")}`);
assert(t2i.classes.includes("KSampler"), "t2i has KSampler");
assert(t2i.classes.includes("TextEncodeQwenImage21"), "t2i has the text encoder");
assert(t2i.unets.includes("qwen-image-2.1-UC-fp8.safetensors"), "t2i unet filename");
assert(t2i.clips.includes("qwen3vl_8b_int8_convrot.safetensors"), "t2i clip filename");
assert(t2i.vaes.includes("qwen_image_2.1_vae_bf16.safetensors"), "t2i vae filename");

const edit = inspectWorkflowEntry(findWorkflow("qwen21_ausboss_gen_edit"));
assert(edit.errors.length === 0, `ausboss template errors: ${edit.errors.join("; ")}`);
assert(edit.classes.includes("AUSBOSS_NODES_Text"), "ausboss text node");
assert(edit.unets.includes("qwen_image_2.1_int8_convrot.safetensors"), "ausboss unet filename");
assert(
  edit.loras.includes("qwen-image-2.1-consistency.safetensors"),
  "ausboss consistency lora is listed even when the template disables it",
);

console.log("workflow lint selfcheck ok");
