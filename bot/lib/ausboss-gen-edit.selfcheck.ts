import { acceptImageRef, assertAusbossRequest } from "./ausboss-gen-edit";
import { buildPromptGraph } from "./comfy-client";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function eq(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
  }
}

function throws(fn: () => void, pattern: string): void {
  try {
    fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(pattern)) {
      throw new Error(`expected message containing ${JSON.stringify(pattern)} but got ${JSON.stringify(message)}`);
    }
    return;
  }
  throw new Error(`expected throw containing ${JSON.stringify(pattern)}`);
}

function loraEnabled(raw: unknown, name: string): boolean {
  const list = JSON.parse(typeof raw === "string" ? raw : "[]") as Array<{ name?: string; enabled?: boolean }>;
  const found = list.find((item) => item.name === name);
  return found?.enabled === true;
}

const edit = buildPromptGraph("qwen21_ausboss_gen_edit", {
  prompt: "make it snow",
  negativePrompt: "blur",
  mode: "edit",
  image: "photo.png [input]",
  seed: 7,
  steps: 20,
});
eq(edit.workflow.id, "qwen21_ausboss_gen_edit", "edit workflow id");
eq(edit.resolved.mode, "edit", "edit mode");
eq(edit.resolved.source_image, "photo.png [input]", "source image");
eq(edit.resolved.seed, 7, "edit seed");
eq(edit.resolved.steps, 20, "edit steps");
eq(edit.resolved.cfg, 1, "cfg stays 1");
eq(edit.resolved.sampler, "euler", "sampler stays euler");
eq(edit.resolved.scheduler, "simple", "scheduler stays simple");
eq(edit.resolved.width, null, "edit has no latent width");
eq(edit.resolved.prompt, "make it snow", "prompt comes from the text node");
eq(edit.resolved.negative_prompt, "blur", "negative is set");
eq(edit.prompt["3"]?.inputs.text, "make it snow", "text node replaced");
eq(edit.prompt["6"]?.inputs.image, "photo.png [input]", "crop node image");
eq(edit.prompt["39:25"]?.inputs.switch, true, "edit uses the picture latent");
eq(edit.prompt["39:222"]?.inputs.switch, true, "edit resizes back");
eq(edit.prompt["41:220"]?.inputs.switch, false, "auto prompt stays off");
eq(edit.prompt["39:66"]?.inputs.switch, false, "fast stays off");
eq(edit.prompt["39:231"]?.inputs.switch, false, "upscale stays off");
assert(Array.isArray(edit.prompt["39:24"]?.inputs.prompt), "encoder prompt stays a link");
assert(loraEnabled(edit.prompt["11"]?.inputs.loras, "qwen-image-2.1-consistency.safetensors"), "edit enables consistency");
assert(!loraEnabled(edit.prompt["11"]?.inputs.loras, "mom_face_qwen21_r16.safetensors"), "prompt without mom disables mom face");

const generated = buildPromptGraph("qwen21_ausboss_gen_edit", {
  prompt: "a glass figure",
  mode: "generate",
  seed: 1,
});
eq(generated.resolved.mode, "generate", "generate mode");
eq(generated.resolved.source_image, null, "generate has no source image");
eq(generated.resolved.width, 992, "template width");
eq(generated.resolved.height, 1536, "template height");
eq(generated.prompt["39:25"]?.inputs.switch, false, "generate uses latent size");
eq(generated.prompt["39:222"]?.inputs.switch, false, "generate does not resize to the source");
eq(generated.prompt["54"], undefined, "compare node is not executed for generate");
eq(generated.prompt["39:24"]?.inputs["images.image_1"], undefined, "generate encoder has no reference image");
assert(String(generated.prompt["6"]?.inputs.image).includes("Qwen21_UC_inpaint"), "unused crop filename stays in the template");
assert(!loraEnabled(generated.prompt["11"]?.inputs.loras, "qwen-image-2.1-consistency.safetensors"), "generate disables consistency");

const mom = buildPromptGraph("qwen21_ausboss_gen_edit", {
  prompt: "a mom portrait",
  mode: "generate",
  seed: 2,
});
assert(loraEnabled(mom.prompt["11"]?.inputs.loras, "mom_face_qwen21_r16.safetensors"), "mom keeps mom face enabled");
eq(mom.loraNote, null, "template mom face does not add a second note");

const replaced = buildPromptGraph("qwen21_ausboss_gen_edit", {
  prompt: "keep the face",
  mode: "edit",
  image: "Photo.PNG [OUTPUT]",
  disableLora: true,
  seed: 3,
});
eq(replaced.resolved.source_image, "Photo.PNG [output]", "image folder is normalized");
eq(replaced.prompt["11"]?.inputs.loras, "[]", "disable_lora clears the stack");

throws(
  () => buildPromptGraph("qwen21_ausboss_gen_edit", { prompt: "x", mode: "edit", seed: 1 }),
  "requires image",
);
throws(
  () =>
    buildPromptGraph("qwen21_ausboss_gen_edit", {
      prompt: "x",
      mode: "generate",
      image: "a.png [input]",
      seed: 1,
    }),
  "does not take image",
);
throws(
  () =>
    buildPromptGraph("qwen21_ausboss_gen_edit", {
      prompt: "x",
      mode: "edit",
      image: "a.png [input]",
      width: 1024,
      seed: 1,
    }),
  "Do not pass width",
);
throws(
  () => buildPromptGraph("qwen21_ausboss_gen_edit", { prompt: "x", mode: "generate", cfg: 2.5, seed: 1 }),
  "CFG 1",
);
throws(
  () =>
    buildPromptGraph("qwen21_ausboss_gen_edit", {
      prompt: "x",
      mode: "edit",
      image: "../secret.png [input]",
      seed: 1,
    }),
  "no path",
);
throws(
  () => buildPromptGraph("qwen21_uc_t2i", { prompt: "hello", mode: "edit", seed: 1 }),
  "qwen21_ausboss_gen_edit",
);

const localRef = acceptImageRef("C:\\photos\\cat.png");
assert(localRef.kind === "local" && localRef.path === "C:\\photos\\cat.png", "local image path");
assertAusbossRequest({ mode: "edit", image: "C:\\photos\\cat.png" });
throws(
  () =>
    buildPromptGraph("qwen21_ausboss_gen_edit", {
      prompt: "x",
      mode: "edit",
      image: "C:\\photos\\cat.png",
      seed: 1,
    }),
  "no path",
);
throws(() => acceptImageRef("cat.png"), "bare filename");
throws(() => acceptImageRef("C:\\secrets\\ssh.env"), "Refusing");

const t2i = buildPromptGraph(undefined, { prompt: "hello", seed: 3 });
eq(t2i.workflow.id, "qwen21_uc_t2i", "default workflow stays text to image");
eq(t2i.resolved.prompt, "hello", "text to image prompt");
eq(t2i.resolved.mode, null, "text to image has no ausboss mode");
eq(t2i.resolved.width, 1024, "text to image width");
eq(t2i.resolved.sampler, "er_sde", "sampler stays on the template");
eq(t2i.resolved.scheduler, "beta", "scheduler stays on the template");
eq(t2i.prompt["8"]?.inputs.denoise, 1, "denoise stays on the template");

const tuned = buildPromptGraph(undefined, { prompt: "hello", seed: 3, sampler: "euler", scheduler: "simple" });
eq(tuned.resolved.sampler, "euler", "sampler override");
eq(tuned.resolved.scheduler, "simple", "scheduler override");
eq(tuned.resolved.cfg, 2.5, "cfg stays on the template when omitted");
eq(tuned.prompt["8"]?.inputs.denoise, 1, "denoise stays when sampler changes");

throws(
  () => buildPromptGraph(undefined, { prompt: "hello", seed: 1, sampler: "euler;rm" }),
  "sampler",
);
throws(
  () =>
    buildPromptGraph("qwen21_ausboss_gen_edit", {
      prompt: "x",
      mode: "generate",
      seed: 1,
      sampler: "euler",
    }),
  "euler and simple",
);

console.log("ausboss gen-edit selfcheck ok");
