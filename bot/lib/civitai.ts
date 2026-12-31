import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import * as z from "zod/v4";
import { parseEnv, redactSecrets } from "./ssh-env";
import { WORKFLOW_CATALOG, findWorkflow, type WorkflowEntry } from "./workflows/catalog";

export const MODEL_FAMILIES = [
  "qwen-image",
  "sdxl",
  "sd15",
  "flux",
  "pony",
  "illustrious",
  "video",
  "other",
] as const;

export type ModelFamily = (typeof MODEL_FAMILIES)[number];

export const familySchema = z.enum(MODEL_FAMILIES);

export type LocalMatchKind = "exact" | "fuzzy" | "missing" | "unchecked";

export type LocalMatch = {
  localMatch: LocalMatchKind;
  localName: string | null;
  note: string | null;
};

export type CivitaiFileHit = LocalMatch & {
  name: string;
  type: string;
};

export type CivitaiVersionHit = {
  id: number;
  name: string;
  baseModel: string;
  family: ModelFamily;
  adoptable: boolean;
  url: string;
  files: CivitaiFileHit[];
};

export type CivitaiModelHit = {
  id: number;
  name: string;
  type: string;
  url: string;
  versions: CivitaiVersionHit[];
};

export type CivitaiResourceHit = LocalMatch & {
  name: string;
  type: string;
  strength: number | null;
};

export type CivitaiRecipeHit = {
  imageId: number;
  url: string;
  baseModel: string | null;
  family: ModelFamily;
  baseModelKnown: boolean;
  compatible: boolean;
  reactions: number;
  prompt: string | null;
  negative: string | null;
  steps: number | null;
  cfg: number | null;
  sampler: string | null;
  scheduler: string | null;
  width: number | null;
  height: number | null;
  seed: number | null;
  truncated: boolean;
  resources: CivitaiResourceHit[];
};

export type CivitaiAuth = "public" | "token";

/** Official full-catalog front door. civitai.com:443 times out on this network. */
const DEFAULT_ORIGIN = "https://civitai.red";
const ALLOWED_HOSTS = new Set(["civitai.red", "civitai.com", "www.civitai.com"]);
const TIMEOUT_MS = 20_000;
const PROMPT_MAX = 2_000;
const NEGATIVE_MAX = 1_000;
const FETCH_PAGE = 100;

/** Exact Civitai `baseModel` labels for the Qwen-Image family. Video labels are not listed. */
const QWEN_IMAGE_BASE_MODELS = ["Qwen", "Qwen Image", "Qwen 2", "Qwen 2.1"] as const;

const API_BASE_MODELS: Partial<Record<ModelFamily, readonly string[]>> = {
  "qwen-image": QWEN_IMAGE_BASE_MODELS,
  sdxl: ["SDXL 0.9", "SDXL 1.0", "SDXL Lightning", "SDXL Hyper"],
  sd15: ["SD 1.4", "SD 1.5"],
  flux: ["Flux.1 D", "Flux.1 S"],
  pony: ["Pony"],
  illustrious: ["Illustrious"],
};

const DEFAULT_MODEL_TYPES = ["Checkpoint", "LORA", "LoCon", "DoRA", "VAE"] as const;

const STOP_TOKENS = new Set([
  "fp8",
  "fp16",
  "bf16",
  "fp32",
  "e4m3fn",
  "e5m2",
  "safetensors",
  "ckpt",
  "pt",
  "pth",
  "bin",
  "gguf",
  "lora",
  "locon",
  "dora",
  "the",
  "and",
  "of",
  "pruned",
  "ema",
]);

export function classifyBaseModel(baseModel: string | null | undefined): ModelFamily {
  const value = (baseModel ?? "").trim().toLowerCase();
  if (!value) return "other";
  if (/video|\bwan\b|hunyuan|\bltxv?\b|cogvideo|\bmochi\b|animatediff|\bsvd\b/.test(value)) {
    return "video";
  }
  if (/\bpony\b/.test(value)) return "pony";
  if (/\bflux\b/.test(value)) return "flux";
  if (/illustrious/.test(value)) return "illustrious";
  if (/sdxl|sd xl|stable diffusion xl/.test(value)) return "sdxl";
  if (/sd\s*1\.[45]|stable diffusion 1/.test(value)) return "sd15";
  if (/\bqwen\b/.test(value)) return "qwen-image";
  return "other";
}

export function isModelFamily(value: string): value is ModelFamily {
  return (MODEL_FAMILIES as readonly string[]).includes(value);
}

export type Scope =
  | { ok: true; workflow: string | null; family: ModelFamily | null }
  | { ok: false; message: string };

export function resolveScope(input: { workflow?: string; family?: ModelFamily }): Scope {
  let workflow: WorkflowEntry | null = null;
  if (input.workflow) {
    try {
      workflow = findWorkflow(input.workflow);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  if (workflow) {
    const allowed: ModelFamily[] = [];
    for (const name of workflow.families) {
      if (!isModelFamily(name) || name === "other") {
        return { ok: false, message: `Workflow ${workflow.id} has an unknown family "${name}".` };
      }
      allowed.push(name);
    }
    if (allowed.length === 0) {
      return { ok: false, message: `Workflow ${workflow.id} does not declare a model family.` };
    }
    if (input.family && !allowed.includes(input.family)) {
      return {
        ok: false,
        message: `Workflow ${workflow.id} only accepts ${allowed.join(", ")}. Refusing ${input.family}.`,
      };
    }
    const family = input.family ?? (allowed.length === 1 ? allowed[0] : undefined);
    if (!family) {
      return {
        ok: false,
        message: `Workflow ${workflow.id} allows ${allowed.join(", ")}. Pass family.`,
      };
    }
    const videoBlock = blockVideo(family);
    if (videoBlock) return { ok: false, message: videoBlock };
    return { ok: true, workflow: workflow.id, family };
  }

  if (input.family) {
    const videoBlock = blockVideo(input.family);
    if (videoBlock) return { ok: false, message: videoBlock };
  }
  return { ok: true, workflow: null, family: input.family ?? null };
}

function blockVideo(family: ModelFamily): string | null {
  if (family !== "video") return null;
  const registered = WORKFLOW_CATALOG.some((entry) => entry.kind === "video" || entry.families.includes("video"));
  if (registered) return null;
  return "No video workflow is registered in the catalog. Refusing video recipes.";
}

export function matchLocalFile(civitaiName: string, localFiles: readonly string[] | undefined): LocalMatch {
  if (!localFiles) {
    return { localMatch: "unchecked", localName: null, note: null };
  }
  const wantedName = fileName(civitaiName);
  const wantedNorm = normalizeName(wantedName);
  if (!wantedNorm) {
    return { localMatch: "missing", localName: null, note: "missing locally" };
  }

  let best: { file: string; score: number; exact: boolean } | null = null;
  for (const file of localFiles) {
    if (typeof file !== "string" || !file.trim()) continue;
    const local = fileName(file.trim());
    const norm = normalizeName(local);
    if (!norm) continue;
    if (norm === wantedNorm) {
      return { localMatch: "exact", localName: local, note: null };
    }
    const score = fuzzyScore(wantedName, local);
    if (score <= 0) continue;
    if (!best || score > best.score) best = { file: local, score, exact: false };
  }
  if (best) {
    return { localMatch: "fuzzy", localName: best.file, note: `local may be named ${best.file}` };
  }
  return { localMatch: "missing", localName: null, note: "missing locally" };
}

export function civitaiEnvPaths(stateRoot: string): string[] {
  const primary = join(stateRoot, "civitai.env");
  const parent = dirname(stateRoot);
  if (basename(parent) !== ".agent-serve") return [primary];
  const shared = join(parent, "civitai.env");
  return shared === primary ? [primary] : [primary, shared];
}

export function resolveCivitaiOrigin(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return DEFAULT_ORIGIN;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("CIVITAI_API_ORIGIN must be an absolute https URL.");
  }
  const host = url.hostname.toLowerCase();
  const barePath = url.pathname === "" || url.pathname === "/";
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !barePath ||
    !ALLOWED_HOSTS.has(host)
  ) {
    throw new Error(
      "CIVITAI_API_ORIGIN must be https://civitai.red or https://civitai.com with no path, query, or userinfo.",
    );
  }
  return url.origin;
}

export function loadCivitaiAuth(stateRoot: string): { auth: CivitaiAuth; token: string | null; origin: string } {
  let token: string | null = null;
  let origin: string | null = null;
  for (const filePath of civitaiEnvPaths(stateRoot)) {
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue;
      throw new Error(`Could not read Civitai env file at ${filePath}.`);
    }
    const parsed = parseEnv(raw);
    if (!token) {
      const found = (parsed.CIVITAI_API_TOKEN || parsed.CIVITAI_API_KEY || "").trim();
      if (found) token = found;
    }
    if (origin === null && (parsed.CIVITAI_API_ORIGIN ?? "").trim()) {
      origin = resolveCivitaiOrigin(parsed.CIVITAI_API_ORIGIN);
    }
  }
  return { auth: token ? "token" : "public", token, origin: origin ?? DEFAULT_ORIGIN };
}

/** Keep the undici cause. `TypeError: fetch failed` alone hides a 10s connect timeout. */
export function describeFetchFailure(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const code = "code" in current && typeof current.code === "string" ? current.code : "";
    const name = current.name && current.name !== "Error" && current.name !== "TypeError" ? current.name : "";
    const message = current.message.replace(/\s+/g, " ").trim();
    const text = [name, code, message === "fetch failed" ? "" : message].filter(Boolean).join(" ");
    if (text && !seen.has(text)) {
      seen.add(text);
      parts.push(text.slice(0, 220));
    }
    current = current.cause;
  }
  return parts.join("; ").slice(0, 400);
}

export function publicErrorMessage(error: unknown, token: string | null): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw, token ? [token] : []);
}

export async function civitaiGet(
  pathname: "/api/v1/models" | "/api/v1/images",
  params: URLSearchParams,
  token: string | null,
  origin: string = DEFAULT_ORIGIN,
): Promise<unknown> {
  const root = resolveCivitaiOrigin(origin);
  const url = new URL(pathname, root);
  url.search = params.toString();
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "gpu-gen/civitai-client",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const host = new URL(root).host;
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error(`Civitai request timed out after ${TIMEOUT_MS}ms (${host}).`);
    }
    const detail = describeFetchFailure(error);
    throw new Error(
      `Civitai request failed before a response arrived (${host})${detail ? `: ${detail}` : "."}`,
    );
  }

  if (response.status === 429) {
    throw new Error(
      "Civitai rate-limited this request (HTTP 429). Retry later, or set CIVITAI_API_TOKEN in .agent-serve/civitai.env.",
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(`Civitai rejected the API token (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(`Civitai returned HTTP ${response.status} for ${pathname}.`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`Civitai returned a non-JSON body (HTTP ${response.status}).`);
  }
}

export type ModelSearchQuery = {
  query: string;
  family: ModelFamily | null;
  baseModel?: string;
  types?: readonly string[];
  sort?: "Highest Rated" | "Most Downloaded" | "Newest";
  limit: number;
  localFiles?: readonly string[];
  origin?: string;
};

export function compactModels(
  payload: unknown,
  query: ModelSearchQuery,
): { models: CivitaiModelHit[]; omittedVersions: number } {
  const items = arrayFrom(payload, "items");
  const models: CivitaiModelHit[] = [];
  let omittedVersions = 0;

  for (const item of items) {
    if (!isRecord(item) || !isPositiveInt(item.id) || typeof item.name !== "string") continue;
    const versions: CivitaiVersionHit[] = [];
    const rawVersions = Array.isArray(item.modelVersions) ? item.modelVersions : [];
    for (const version of rawVersions) {
      const compact = compactVersion(item.id, version, query);
      if (compact === "omit") {
        omittedVersions += 1;
        continue;
      }
      if (compact) versions.push(compact);
    }
    versions.sort(compareVersions);
    const kept = versions.slice(0, 4);
    if (kept.length === 0) continue;
    models.push({
      id: item.id,
      name: item.name.trim(),
      type: typeof item.type === "string" ? item.type : "Other",
      url: modelUrl(item.id, query.origin),
      versions: kept,
    });
    if (models.length >= query.limit) break;
  }

  return { models, omittedVersions };
}

export type RecipeQuery = {
  family: ModelFamily | null;
  versionScoped: boolean;
  limit: number;
  localFiles?: readonly string[];
  origin?: string;
};

export function compactRecipes(
  payload: unknown,
  query: RecipeQuery,
): { recipes: CivitaiRecipeHit[]; skippedIncompatible: number; skippedNoMeta: number } {
  const items = arrayFrom(payload, "items");
  const ranked: CivitaiRecipeHit[] = [];
  let skippedIncompatible = 0;
  let skippedNoMeta = 0;

  for (const item of items) {
    const recipe = compactRecipe(item, query);
    if (recipe === "incompatible") {
      skippedIncompatible += 1;
      continue;
    }
    if (recipe === "no-meta") {
      skippedNoMeta += 1;
      continue;
    }
    if (recipe) ranked.push(recipe);
  }

  ranked.sort((a, b) => b.reactions - a.reactions || b.imageId - a.imageId);
  return {
    recipes: ranked.slice(0, query.limit),
    skippedIncompatible,
    skippedNoMeta,
  };
}

export function modelSearchParams(query: ModelSearchQuery): URLSearchParams {
  const params = new URLSearchParams();
  params.set("limit", String(FETCH_PAGE));
  params.set("query", query.query);
  params.set("sort", query.sort ?? "Most Downloaded");
  params.set("period", "AllTime");
  const types = query.types && query.types.length > 0 ? query.types : DEFAULT_MODEL_TYPES;
  for (const type of types) params.append("types", type);
  for (const baseModel of apiBaseModels(query)) params.append("baseModels", baseModel);
  return params;
}

export function imageSearchParams(input: {
  modelId?: number;
  modelVersionId?: number;
  limit: number;
}): URLSearchParams {
  const params = new URLSearchParams();
  const fetchLimit = Math.min(FETCH_PAGE, Math.max(input.limit, 20));
  params.set("limit", String(fetchLimit));
  params.set("withMeta", "true");
  params.set("sort", "Most Reactions");
  params.set("period", "AllTime");
  if (input.modelId !== undefined) params.set("modelId", String(input.modelId));
  if (input.modelVersionId !== undefined) params.set("modelVersionId", String(input.modelVersionId));
  return params;
}

function apiBaseModels(query: ModelSearchQuery): string[] {
  if (query.baseModel) return [query.baseModel];
  if (!query.family) return [];
  if (query.family === "qwen-image" && /\bqwen\b/i.test(query.query)) return [];
  return [...(API_BASE_MODELS[query.family] ?? [])];
}

function compactVersion(
  modelId: number,
  version: unknown,
  query: ModelSearchQuery,
): CivitaiVersionHit | "omit" | null {
  if (!isRecord(version) || !isPositiveInt(version.id)) return null;
  const baseModel = typeof version.baseModel === "string" ? version.baseModel.trim() : "";
  if (!baseModel) return null;
  const family = classifyBaseModel(baseModel);
  if (query.baseModel && baseModel.toLowerCase() !== query.baseModel.toLowerCase()) return "omit";
  if (query.family && family !== query.family) return "omit";
  if (family === "video" && !catalogHasVideo()) return "omit";

  const files = compactFiles(version.files, query.localFiles);
  if (files.length === 0) return null;
  const adoptable = query.family !== null && family === query.family;
  return {
    id: version.id,
    name: typeof version.name === "string" && version.name.trim() ? version.name.trim() : `version ${version.id}`,
    baseModel,
    family,
    adoptable,
    url: `${modelUrl(modelId, query.origin)}?modelVersionId=${version.id}`,
    files,
  };
}

function compactFiles(files: unknown, localFiles: readonly string[] | undefined): CivitaiFileHit[] {
  if (!Array.isArray(files)) return [];
  const out: CivitaiFileHit[] = [];
  for (const file of files) {
    if (!isRecord(file) || typeof file.name !== "string") continue;
    const name = fileName(file.name.trim());
    if (!name || !isWeightFile(name, typeof file.type === "string" ? file.type : "")) continue;
    const alias = typeof file.overrideName === "string" ? file.overrideName : undefined;
    const primary = matchLocalFile(name, localFiles);
    const viaAlias = alias ? matchLocalFile(alias, localFiles) : null;
    const chosen = chooseMatch(primary, viaAlias);
    out.push({
      name,
      type: typeof file.type === "string" && file.type.trim() ? file.type : "Model",
      ...chosen,
    });
    if (out.length >= 6) break;
  }
  return out;
}

function chooseMatch(primary: LocalMatch, alias: LocalMatch | null): LocalMatch {
  if (primary.localMatch === "exact") return primary;
  if (!alias || alias.localMatch === "unchecked" || alias.localMatch === "missing") return primary;
  if (primary.localMatch === "fuzzy" && alias.localMatch !== "exact") {
    return primary;
  }
  if (alias.localMatch === "exact" || alias.localMatch === "fuzzy") {
    return {
      localMatch: "fuzzy",
      localName: alias.localName,
      note: alias.localName ? `local may be named ${alias.localName}` : "missing locally",
    };
  }
  return primary;
}

function compactRecipe(item: unknown, query: RecipeQuery): CivitaiRecipeHit | "incompatible" | "no-meta" | null {
  if (!isRecord(item) || !isPositiveInt(item.id)) return null;
  const baseModel = typeof item.baseModel === "string" && item.baseModel.trim() ? item.baseModel.trim() : null;
  const family = classifyBaseModel(baseModel);
  if (family === "video" && !catalogHasVideo()) return "incompatible";
  if (query.family) {
    if (baseModel) {
      if (family !== query.family) return "incompatible";
    } else if (!query.versionScoped) {
      return "incompatible";
    }
  }

  const meta = unwrapMeta(item.meta);
  if (!meta) return "no-meta";
  const promptRaw = asText(pick(meta, ["prompt"]), PROMPT_MAX + 1);
  const negativeRaw = asText(pick(meta, ["negativeprompt", "negative prompt", "negative_prompt"]), NEGATIVE_MAX + 1);
  const steps = asInt(pick(meta, ["steps"]));
  const cfg = asNumber(pick(meta, ["cfgscale", "cfg", "cfg scale"]));
  const sampler = asText(pick(meta, ["sampler"]), 80);
  const scheduler = asText(pick(meta, ["scheduler", "schedule type"]), 80);
  if (!promptRaw && steps === null && cfg === null && !sampler) return "no-meta";

  const size = parseSize(pick(meta, ["size"]));
  const width = asInt(pick(meta, ["width"])) ?? size.width ?? asInt(item.width);
  const height = asInt(pick(meta, ["height"])) ?? size.height ?? asInt(item.height);
  const prompt = promptRaw ? promptRaw.slice(0, PROMPT_MAX) : null;
  const negative = negativeRaw ? negativeRaw.slice(0, NEGATIVE_MAX) : null;
  const compatible = query.family === null ? false : baseModel ? family === query.family : query.versionScoped;

  return {
    imageId: item.id,
    url: `${pageOrigin(query.origin)}/images/${item.id}`,
    baseModel,
    family,
    baseModelKnown: baseModel !== null,
    compatible,
    reactions: reactionScore(item.stats),
    prompt,
    negative,
    steps,
    cfg,
    sampler,
    scheduler,
    width,
    height,
    seed: asInt(pick(meta, ["seed"])),
    truncated: (promptRaw?.length ?? 0) > PROMPT_MAX || (negativeRaw?.length ?? 0) > NEGATIVE_MAX,
    resources: compactResources(meta, query.localFiles),
  };
}

function compactResources(meta: Record<string, unknown>, localFiles: readonly string[] | undefined): CivitaiResourceHit[] {
  const raw = pick(meta, ["resources"]);
  if (!Array.isArray(raw)) return [];
  const out: CivitaiResourceHit[] = [];
  const seen = new Set<string>();
  for (const resource of raw) {
    if (!isRecord(resource)) continue;
    const name = asText(resource.name ?? resource.modelName, 180);
    if (!name) continue;
    const type = asText(resource.type, 40) ?? "unknown";
    const key = `${type.toLowerCase()}::${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const strength = asNumber(resource.weight ?? resource.strength ?? resource.multiplier);
    out.push({
      name,
      type,
      strength,
      ...matchLocalFile(name, localFiles),
    });
    if (out.length >= 8) break;
  }
  return out;
}

function compareVersions(a: CivitaiVersionHit, b: CivitaiVersionHit): number {
  return rankMatch(b.files) - rankMatch(a.files);
}

function rankMatch(files: CivitaiFileHit[]): number {
  if (files.some((file) => file.localMatch === "exact")) return 3;
  if (files.some((file) => file.localMatch === "fuzzy")) return 2;
  if (files.some((file) => file.localMatch === "unchecked")) return 1;
  return 0;
}

function catalogHasVideo(): boolean {
  return WORKFLOW_CATALOG.some((entry) => entry.kind === "video" || entry.families.includes("video"));
}

function pageOrigin(origin: string | undefined): string {
  return resolveCivitaiOrigin(origin ?? DEFAULT_ORIGIN);
}

function modelUrl(id: number, origin: string | undefined): string {
  return `${pageOrigin(origin)}/models/${id}`;
}

function unwrapMeta(meta: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 3) return null;
  let value = meta;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;
  if (!pick(value, ["prompt", "steps", "cfgscale", "cfg", "sampler"]) && isRecord(value.meta)) {
    return unwrapMeta(value.meta, depth + 1);
  }
  return value;
}

function reactionScore(stats: unknown): number {
  if (!isRecord(stats)) return 0;
  return ["likeCount", "heartCount", "laughCount", "commentCount"].reduce((sum, key) => {
    const value = stats[key];
    return sum + (typeof value === "number" && Number.isFinite(value) ? value : 0);
  }, 0);
}

function parseSize(value: unknown): { width: number | null; height: number | null } {
  const text = typeof value === "string" ? value : "";
  const match = text.match(/(\d+)\s*[x×]\s*(\d+)/i);
  if (!match) return { width: null, height: null };
  return { width: Number(match[1]), height: Number(match[2]) };
}

function isWeightFile(name: string, type: string): boolean {
  if (/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i.test(name)) return true;
  const normalized = type.trim().toLowerCase();
  return normalized === "model" || normalized === "vae" || normalized === "pruned model";
}

function fuzzyScore(civitaiName: string, localName: string): number {
  const left = new Set(significantTokens(civitaiName));
  const right = new Set(significantTokens(localName));
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const union = left.size + right.size - shared;
  const jaccard = union === 0 ? 0 : shared / union;
  if (shared >= 2 && jaccard >= 0.75) return jaccard;

  const a = normalizeName(civitaiName);
  const b = normalizeName(localName);
  if (!a || !b) return 0;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 12 && longer.includes(shorter)) {
    const ratio = shorter.length / longer.length;
    if (ratio >= 0.75) return ratio;
  }
  return 0;
}

function significantTokens(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2 && !STOP_TOKENS.has(token) && !/^v\d+$/.test(token));
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, "")
    .replace(/[^a-z0-9]+/g, "");
}

function fileName(name: string): string {
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1] ?? name;
}

function arrayFrom(payload: unknown, key: string): unknown[] {
  if (!isRecord(payload)) return [];
  const value = payload[key];
  return Array.isArray(value) ? value : [];
}

function pick(record: Record<string, unknown>, names: readonly string[]): unknown {
  const folded = new Map(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
  for (const name of names) {
    if (folded.has(name.toLowerCase())) return folded.get(name.toLowerCase());
  }
  return undefined;
}

function asText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.length <= max ? cleaned : cleaned.slice(0, max);
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asInt(value: unknown): number | null {
  const parsed = asNumber(value);
  if (parsed === null || !Number.isSafeInteger(parsed)) return null;
  return parsed;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
