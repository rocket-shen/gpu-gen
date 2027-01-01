import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { listFailures, listRecipes, type FailedRecipe, type Recipe } from "../lib/recipes";

const DEFAULT_WORKFLOW = "qwen21_uc_t2i";
const DEFAULT_LIMIT = 5;

const inputSchema = z.object({
  workflow: z.string().min(1).optional(),
  limit: z.number().int().positive().max(50).optional(),
  verdict: z.enum(["keep", "reject"]).optional(),
});

type ListedRecipe = {
  workflow: string;
  model: string;
  text_encoder: string;
  text_encoder_type?: string;
  vae?: string;
  text_encoder_resolution?: number;
  prompt: string;
  negative_prompt: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  seed: number;
  loras: Recipe["loras"];
};

type ListedFailure = {
  workflow: string;
  prompt: string;
  reason: string;
  model: string;
  sampler: string;
  scheduler: string;
  steps: number | null;
  cfg: number | null;
  seed: number | null;
  width: number | null;
  height: number | null;
  mode: string | null;
};

export default defineTool({
  description:
    "List saved generation recipes, newest first. Pass the current workflow. The default workflow is qwen21_uc_t2i, the default verdict is keep, and the default limit is 5. Pass verdict reject to list failed attempts. Do not reuse a rejected recipe as the next default.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(input, ctx) {
    const verdict = input.verdict ?? "keep";
    const workflow = input.workflow?.trim() || DEFAULT_WORKFLOW;
    const limit = input.limit ?? DEFAULT_LIMIT;
    if (verdict === "reject") {
      const recipes = listFailures(ctx.stateRoot, { workflow, limit }).map(slimFailure);
      return {
        status: "ok" as const,
        verdict,
        workflow,
        count: recipes.length,
        recipes,
        message:
          recipes.length > 0
            ? `Found ${recipes.length} rejected attempt(s) for ${workflow}. Do not reuse them as the next default.`
            : `No rejected attempts yet for ${workflow}.`,
      };
    }
    const recipes = listRecipes(ctx.stateRoot, { workflow, limit }).map(slimRecipe);
    return {
      status: "ok" as const,
      verdict,
      workflow,
      count: recipes.length,
      recipes,
      message:
        recipes.length > 0
          ? `Found ${recipes.length} saved recipe(s) for ${workflow}.`
          : `No saved recipes yet for ${workflow}.`,
    };
  },
});

function slimRecipe(recipe: Recipe): ListedRecipe {
  return {
    workflow: recipe.workflow,
    model: recipe.model,
    text_encoder: recipe.text_encoder,
    text_encoder_type: recipe.text_encoder_type,
    vae: recipe.vae,
    text_encoder_resolution: recipe.text_encoder_resolution,
    prompt: recipe.prompt,
    negative_prompt: recipe.negative_prompt,
    width: recipe.width,
    height: recipe.height,
    steps: recipe.steps,
    cfg: recipe.cfg,
    sampler: recipe.sampler,
    scheduler: recipe.scheduler,
    seed: recipe.seed,
    loras: recipe.loras,
  };
}

function slimFailure(recipe: FailedRecipe): ListedFailure {
  return {
    workflow: recipe.workflow,
    prompt: recipe.prompt,
    reason: recipe.reason,
    model: recipe.model,
    sampler: recipe.sampler,
    scheduler: recipe.scheduler,
    steps: recipe.steps,
    cfg: recipe.cfg,
    seed: recipe.seed,
    width: recipe.width,
    height: recipe.height,
    mode: recipe.mode,
  };
}
