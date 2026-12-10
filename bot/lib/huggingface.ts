import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseEnv, redactSecrets } from "./ssh-env";

const ORIGIN = "https://huggingface.co";
const TIMEOUT_MS = 20_000;

export const WEIGHT_EXT = /\.(safetensors|gguf|ckpt|pt|pth|bin)$/i;

export type RepoPackaging = "single_file" | "diffusers" | "unknown";

export function hfEnvPaths(stateRoot: string): string[] {
  const primary = join(stateRoot, "hf.env");
  const parent = dirname(stateRoot);
  if (basename(parent) !== ".agent-serve") return [primary];
  const shared = join(parent, "hf.env");
  return shared === primary ? [primary] : [primary, shared];
}

export function loadHfToken(stateRoot: string): string | null {
  for (const filePath of hfEnvPaths(stateRoot)) {
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue;
      throw new Error(`Could not read Hugging Face env file at ${filePath}.`);
    }
    const token = (parseEnv(raw).HF_TOKEN ?? "").trim();
    if (token) return token;
  }
  return null;
}

export async function hfGet(
  pathname: string,
  params: URLSearchParams,
  token: string | null,
): Promise<unknown> {
  const url = new URL(pathname, ORIGIN);
  url.search = params.toString();
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "gpu-gen/hf-client",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Error("Hugging Face request failed or timed out.");
  }
  if (response.status === 429) {
    throw new Error("Hugging Face rate-limited this request (HTTP 429). Retry later or set HF_TOKEN in hf.env.");
  }
  if (response.status === 404) throw new Error("Hugging Face repo not found (HTTP 404).");
  if (response.status === 401 || response.status === 403) {
    throw new Error(`Hugging Face denied access (HTTP ${response.status}); the repo may be gated or private.`);
  }
  if (!response.ok) throw new Error(`Hugging Face returned HTTP ${response.status}.`);
  return response.json();
}

export function safeError(error: unknown, token: string | null): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw, token ? [token] : []);
}

export function redactReadme(text: string, token: string | null): string {
  return redactSecrets(text, token ? [token] : []);
}

/** A single-file weight can be loaded by ComfyUI. Diffusers layouts need a repack. */
export function repoPackaging(paths: readonly string[]): RepoPackaging {
  if (paths.some((path) => WEIGHT_EXT.test(path))) return "single_file";
  const diffusers = paths.some(
    (path) => /(^|\/)model_index\.json$/i.test(path) || /safetensors\.index\.json$/i.test(path),
  );
  return diffusers ? "diffusers" : "unknown";
}
