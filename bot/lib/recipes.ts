import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export type SavedLora = {
  name: string;
  strength: number;
  strength_clip?: number;
};

export type Recipe = {
  id: string;
  savedAt: string;
  note?: string;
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
  loras: SavedLora[];
  images: Array<{ filename: string; localPath: string }>;
};

export type FailedRecipe = {
  id: string;
  savedAt: string;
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

export function recipesPath(stateRoot: string): string {
  return join(stateRoot, "recipes.jsonl");
}

export function failuresPath(stateRoot: string): string {
  return join(stateRoot, "failures.jsonl");
}

export function saveRecipe(
  stateRoot: string,
  recipe: Omit<Recipe, "id" | "savedAt"> & { id?: string; savedAt?: string },
): { recipe: Recipe; duplicate: boolean } {
  const record: Recipe = {
    ...recipe,
    id: recipe.id ?? newRecipeId(),
    savedAt: recipe.savedAt ?? new Date().toISOString(),
    model: recipe.model ?? "",
    text_encoder: recipe.text_encoder ?? "",
    loras: recipe.loras ?? [],
    images: recipe.images ?? [],
  };
  const existing = listRecipes(stateRoot, { limit: "all" }).find(
    (item) => recipeSignature(item) === recipeSignature(record),
  );
  if (existing) return { recipe: existing, duplicate: true };
  assertRecipeImages(stateRoot, record.images);
  appendFileSync(recipesPath(stateRoot), `${JSON.stringify(record)}\n`, "utf8");
  return { recipe: record, duplicate: false };
}

function assertRecipeImages(
  stateRoot: string,
  images: Array<{ filename: string; localPath: string }>,
): void {
  if (images.length === 0) return;
  const root = resolve(join(dirname(stateRoot), "outputs"));
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Recipe images must live in ${root}, and that directory does not exist.`);
  }
  const realRoot = realpathSync(root);
  for (const image of images) {
    if (!existsSync(image.localPath) || !statSync(image.localPath).isFile()) {
      throw new Error(`Recipe image does not exist: ${image.localPath}`);
    }
    const realFile = realpathSync(image.localPath);
    const rel = relative(realRoot, realFile);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`Recipe image is outside the outputs directory: ${image.localPath}`);
    }
  }
}

function recipeSignature(recipe: Recipe): string {
  const loras = [...recipe.loras]
    .map((lora) => ({
      name: lora.name,
      strength: lora.strength,
      strength_clip: lora.strength_clip ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.strength - b.strength);
  return JSON.stringify({
    workflow: recipe.workflow,
    model: recipe.model,
    text_encoder: recipe.text_encoder,
    text_encoder_type: recipe.text_encoder_type ?? null,
    vae: recipe.vae ?? null,
    text_encoder_resolution: recipe.text_encoder_resolution ?? null,
    prompt: recipe.prompt,
    negative_prompt: recipe.negative_prompt,
    width: recipe.width,
    height: recipe.height,
    steps: recipe.steps,
    cfg: recipe.cfg,
    sampler: recipe.sampler,
    scheduler: recipe.scheduler,
    seed: recipe.seed,
    loras,
  });
}

export function listRecipes(
  stateRoot: string,
  options: { workflow?: string; limit?: number | "all" } = {},
): Recipe[] {
  const file = recipesPath(stateRoot);
  if (!existsSync(file)) return [];
  const records: Recipe[] = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Partial<Recipe> & { workflow: string; prompt: string };
      records.push({
        id: parsed.id ?? "",
        savedAt: parsed.savedAt ?? "",
        note: parsed.note,
        workflow: parsed.workflow,
        model: parsed.model ?? "",
        text_encoder: parsed.text_encoder ?? "",
        text_encoder_type: parsed.text_encoder_type,
        vae: parsed.vae,
        text_encoder_resolution: parsed.text_encoder_resolution,
        prompt: parsed.prompt,
        negative_prompt: parsed.negative_prompt ?? "",
        width: parsed.width ?? 0,
        height: parsed.height ?? 0,
        steps: parsed.steps ?? 0,
        cfg: parsed.cfg ?? 0,
        sampler: parsed.sampler ?? "",
        scheduler: parsed.scheduler ?? "",
        seed: parsed.seed ?? 0,
        loras: parsed.loras ?? [],
        images: parsed.images ?? [],
      });
    } catch {
      // skip a malformed line
    }
  }
  const workflow = options.workflow?.trim();
  const filtered = workflow
    ? records.filter((item) => item.workflow === workflow)
    : records;
  filtered.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  if (options.limit === "all") return filtered;
  return filtered.slice(0, options.limit ?? 10);
}

export function saveFailure(
  stateRoot: string,
  failure: {
    workflow: string;
    prompt: string;
    reason: string;
    id?: string;
    savedAt?: string;
    model?: string;
    sampler?: string;
    scheduler?: string;
    steps?: number | null;
    cfg?: number | null;
    seed?: number | null;
    width?: number | null;
    height?: number | null;
    mode?: string | null;
  },
): { failure: FailedRecipe; duplicate: boolean } {
  const record: FailedRecipe = {
    id: failure.id ?? newFailureId(),
    savedAt: failure.savedAt ?? new Date().toISOString(),
    workflow: failure.workflow,
    prompt: failure.prompt,
    reason: failure.reason.trim(),
    model: failure.model ?? "",
    sampler: failure.sampler ?? "",
    scheduler: failure.scheduler ?? "",
    steps: failure.steps ?? null,
    cfg: failure.cfg ?? null,
    seed: failure.seed ?? null,
    width: failure.width ?? null,
    height: failure.height ?? null,
    mode: failure.mode ?? null,
  };
  if (!record.reason) throw new Error("A rejected recipe needs a reason.");
  const existing = listFailures(stateRoot, { limit: "all" }).find(
    (item) => failureSignature(item) === failureSignature(record),
  );
  if (existing) return { failure: existing, duplicate: true };
  appendFileSync(failuresPath(stateRoot), `${JSON.stringify(record)}\n`, "utf8");
  return { failure: record, duplicate: false };
}

export function listFailures(
  stateRoot: string,
  options: { workflow?: string; limit?: number | "all" } = {},
): FailedRecipe[] {
  const file = failuresPath(stateRoot);
  if (!existsSync(file)) return [];
  const records: FailedRecipe[] = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Partial<FailedRecipe> & { workflow: string; prompt: string; reason: string };
      if (!parsed.reason?.trim()) continue;
      records.push({
        id: parsed.id ?? "",
        savedAt: parsed.savedAt ?? "",
        workflow: parsed.workflow,
        prompt: parsed.prompt,
        reason: parsed.reason,
        model: parsed.model ?? "",
        sampler: parsed.sampler ?? "",
        scheduler: parsed.scheduler ?? "",
        steps: parsed.steps ?? null,
        cfg: parsed.cfg ?? null,
        seed: parsed.seed ?? null,
        width: parsed.width ?? null,
        height: parsed.height ?? null,
        mode: parsed.mode ?? null,
      });
    } catch {
      // skip a malformed line
    }
  }
  const workflow = options.workflow?.trim();
  const filtered = workflow ? records.filter((item) => item.workflow === workflow) : records;
  filtered.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  if (options.limit === "all") return filtered;
  return filtered.slice(0, options.limit ?? 10);
}

function failureSignature(failure: FailedRecipe): string {
  return JSON.stringify({
    workflow: failure.workflow,
    prompt: failure.prompt,
    reason: failure.reason,
    model: failure.model,
    sampler: failure.sampler,
    scheduler: failure.scheduler,
    steps: failure.steps,
    cfg: failure.cfg,
    seed: failure.seed,
    width: failure.width,
    height: failure.height,
    mode: failure.mode,
  });
}

function newRecipeId(): string {
  return `rcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function newFailureId(): string {
  return `fail_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}