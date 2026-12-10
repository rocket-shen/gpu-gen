import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { localImageCandidate, parseComfyImageName } from "./ausboss-gen-edit";

const MAX_BYTES = 25 * 1024 * 1024;

/** Real path of a local image that is allowed to be uploaded. Rejects the agent state directory. */
export function assertLocalImageFile(filePath: string, stateRoot: string): string {
  const candidate = localImageCandidate(filePath);
  let real: string;
  try {
    const stat = statSync(candidate);
    if (!stat.isFile()) throw new Error("Local image is not a file.");
    if (stat.size <= 0 || stat.size > MAX_BYTES) {
      throw new Error(`Local image must be a non-empty file under ${MAX_BYTES} bytes.`);
    }
    real = realpathSync(candidate);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Local image")) throw error;
    throw new Error(`Local image is not a readable file: ${candidate}`);
  }
  const stateReal = realpathSync(resolve(stateRoot));
  if (isInside(stateReal, real)) {
    throw new Error("Refusing to upload a file from the agent state directory.");
  }
  const parent = resolve(stateReal, "..");
  if (basename(parent) === ".agent-serve" && isInside(parent, real)) {
    throw new Error("Refusing to upload a file from the agent state directory.");
  }
  return real;
}

/** POST /upload/image, then return a Comfy combo name such as `gpu-gen-abc.png [input]`. */
export async function uploadComfyImage(localBaseUrl: string, filePath: string): Promise<string> {
  const bytes = readFileSync(filePath);
  const safe = basename(filePath).replace(/[^\w.-]+/g, "_");
  const filename = `gpu-gen-${Date.now().toString(36)}-${safe}`;
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(bytes)]), filename);
  form.append("type", "input");
  form.append("overwrite", "false");
  const response = await fetch(`${localBaseUrl}/upload/image`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  const payload = (await response.json().catch(() => null)) as {
    name?: unknown;
    subfolder?: unknown;
    type?: unknown;
  } | null;
  if (!response.ok || !payload || typeof payload.name !== "string" || !payload.name) {
    throw new Error(`ComfyUI /upload/image returned HTTP ${response.status}.`);
  }
  if (typeof payload.subfolder === "string" && payload.subfolder) {
    throw new Error("ComfyUI stored the upload in a subfolder, which this edit path does not accept.");
  }
  const folder = payload.type === "output" || payload.type === "temp" ? payload.type : "input";
  return parseComfyImageName(`${payload.name} [${folder}]`);
}

function isInside(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
