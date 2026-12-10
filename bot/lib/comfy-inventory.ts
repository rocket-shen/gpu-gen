/** Read-only ComfyUI inventory via /object_info. Shared with comfy_models. */

type Json = Record<string, unknown>;

export const LOADER_PROBES = [
  { key: "checkpoints", cls: "CheckpointLoaderSimple", field: "ckpt_name" },
  { key: "unet", cls: "UNETLoader", field: "unet_name" },
  { key: "unet_gguf", cls: "UnetLoaderGGUF", field: "unet_name" },
  { key: "clip", cls: "CLIPLoader", field: "clip_name" },
  { key: "vae", cls: "VAELoader", field: "vae_name" },
  { key: "loras", cls: "LoraLoader", field: "lora_name" },
  { key: "controlnet", cls: "ControlNetLoader", field: "control_net_name" },
  { key: "clip_vision", cls: "CLIPVisionLoader", field: "clip_name" },
  { key: "upscale", cls: "UpscaleModelLoader", field: "model_name" },
] as const;

export type LoaderKey = (typeof LOADER_PROBES)[number]["key"];

export type LoaderSnapshot =
  | { state: "ok"; files: string[] }
  | { state: "not_installed" }
  | { state: "unavailable"; message: string };

type NodeInfo = {
  input?: { required?: Json; optional?: Json };
};

const CLASS_CACHE_MS = 60_000;
const classNameCache = new Map<string, { at: number; names: string[] }>();

export function comboOptions(widget: unknown): string[] {
  if (!Array.isArray(widget)) return [];
  const head = widget[0];
  if (Array.isArray(head)) return head.map((item) => String(item));
  const spec = widget[1] as { options?: unknown } | undefined;
  const opts = spec?.options;
  return Array.isArray(opts) ? opts.map((item) => String(item)) : [];
}

async function fetchJson(
  base: string,
  path: string,
  timeoutMs: number,
): Promise<{ status: number; data: Json | null }> {
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`ComfyUI ${path} failed: ${message}`);
  }
  if (response.status === 404) return { status: 404, data: null };
  if (!response.ok) throw new Error(`ComfyUI ${path} returned HTTP ${response.status}.`);
  const data = (await response.json()) as unknown;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`ComfyUI ${path} returned an unexpected payload.`);
  }
  return { status: response.status, data: data as Json };
}

function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** null means the node class is not installed. An empty list means the class exists and has no files. */
export async function loaderChoices(base: string, cls: string, field: string): Promise<string[] | null> {
  const { status, data } = await fetchJson(base, `/object_info/${encodeURIComponent(cls)}`, 15_000);
  if (status === 404 || !data || data[cls] === undefined) return null;
  const node = data[cls] as NodeInfo;
  const widget = node.input?.required?.[field] ?? node.input?.optional?.[field];
  return comboOptions(widget);
}

export async function probeLoader(base: string, cls: string, field: string): Promise<LoaderSnapshot> {
  try {
    const names = await loaderChoices(base, cls, field);
    if (names === null) return { state: "not_installed" };
    return { state: "ok", files: uniqueNames(names) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { state: "unavailable", message };
  }
}

async function modelFolderNames(base: string, folder: string): Promise<string[]> {
  const response = await fetch(`${base}/models/${encodeURIComponent(folder)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`ComfyUI /models/${folder} returned HTTP ${response.status}.`);
  const data = (await response.json()) as unknown;
  return Array.isArray(data) ? data.map((item) => String(item)) : [];
}

/** LoraLoader, then /models/loras when that combo is empty or the node is absent. */
export async function probeLoras(base: string): Promise<LoaderSnapshot> {
  const primary = await probeLoader(base, "LoraLoader", "lora_name");
  if (primary.state === "ok" && primary.files.length > 0) return primary;
  try {
    const files = uniqueNames(await modelFolderNames(base, "loras"));
    if (files.length > 0 || primary.state !== "unavailable") {
      return { state: "ok", files };
    }
  } catch {
    // The folder listing failed. Keep the loader result, including unavailable.
  }
  return primary;
}

export async function installedClassNames(base: string): Promise<string[]> {
  return cachedClassNames(base);
}

export async function nodePresence(base: string, classes: string[]): Promise<Record<string, boolean>> {
  const cached = readClassCache(base);
  if (cached) {
    const present = new Set(cached);
    return Object.fromEntries(classes.map((cls) => [cls, present.has(cls)]));
  }
  const entries = await Promise.all(
    classes.map(async (cls) => {
      const { status, data } = await fetchJson(base, `/object_info/${encodeURIComponent(cls)}`, 15_000);
      return [cls, status !== 404 && !!data && data[cls] !== undefined] as const;
    }),
  );
  return Object.fromEntries(entries);
}

export async function searchNodeClasses(base: string, needle: string, limit: number): Promise<string[]> {
  const names = await cachedClassNames(base);
  const query = needle.toLowerCase();
  return names.filter((name) => name.toLowerCase().includes(query)).slice(0, limit);
}

function readClassCache(base: string): string[] | null {
  const hit = classNameCache.get(base);
  if (!hit || Date.now() - hit.at >= CLASS_CACHE_MS) return null;
  return hit.names;
}

async function cachedClassNames(base: string): Promise<string[]> {
  const hit = readClassCache(base);
  if (hit) return hit;
  const { data } = await fetchJson(base, "/object_info", 60_000);
  if (!data) throw new Error("ComfyUI /object_info returned HTTP 404.");
  const names = Object.keys(data).sort();
  classNameCache.set(base, { at: Date.now(), names });
  return names;
}
