import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFailures, listRecipes, saveFailure, saveRecipe } from "./recipes";

function eq(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
  }
}

const state = mkdtempSync(join(tmpdir(), "gpu-gen-recipes-"));
const kept = saveRecipe(state, {
  workflow: "qwen21_uc_t2i",
  model: "qwen-image-2.1-UC-fp8.safetensors",
  text_encoder: "qwen3vl_8b_int8_convrot.safetensors",
  prompt: "a red cube",
  negative_prompt: "",
  width: 1024,
  height: 1024,
  steps: 25,
  cfg: 2.5,
  sampler: "er_sde",
  scheduler: "beta",
  seed: 1,
  loras: [],
  images: [],
});
eq(kept.duplicate, false, "first praise is stored");
eq(listRecipes(state).length, 1, "praise list");
eq(listFailures(state).length, 0, "praise is not a failure");

const rejected = saveFailure(state, {
  workflow: "qwen21_uc_t2i",
  prompt: "a red cube",
  reason: "face melted",
  sampler: "er_sde",
  scheduler: "beta",
  steps: 25,
  cfg: 2.5,
  seed: 1,
});
eq(rejected.duplicate, false, "rejection is stored");
eq(rejected.failure.id.startsWith("fail_"), true, "failure id");
eq(listRecipes(state).length, 1, "default list hides rejections");
eq(listFailures(state).length, 1, "rejection list");
eq(saveFailure(state, rejected.failure).duplicate, true, "same rejection is not stored twice");

console.log("recipes selfcheck ok");
