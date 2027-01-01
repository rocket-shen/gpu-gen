import { posix } from "node:path";
import { shq, sshExec, sshExecBuffer } from "./ssh-exec";
import type { GpuSshEnv } from "./ssh-env";

export const COMFY_OUTPUT_ROOT = "/root/autodl-tmp/ComfyUI/output";

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const LIST_LIMIT = 200;
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;

export type OutputImage = {
  filename: string;
  subfolder: string;
  remotePath: string;
  bytes: number;
  mtime: number;
};

export function galleryBaseUrl(): string {
  const port = process.env.AGENT_SERVE_PORT || process.env.PORT || "3000";
  return `http://127.0.0.1:${port}/gpu-gen/v1/channels/gallery`;
}

export function galleryBaseFromRequest(request: Request): string {
  const url = new URL(request.url);
  const marker = "/v1/channels/gallery";
  const index = url.pathname.indexOf(marker);
  if (index < 0) return galleryBaseUrl();
  return `${url.origin}${url.pathname.slice(0, index + marker.length)}`;
}

export function outputLinks(
  image: { filename: string; subfolder: string },
  base = galleryBaseUrl(),
): {
  viewUrl: string;
  downloadUrl: string;
} {
  const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder });
  return {
    viewUrl: `${base}/view?${query}`,
    downloadUrl: `${base}/download?${query}`,
  };
}

export function splitRemoteOutput(remotePath: string): { filename: string; subfolder: string } {
  const relative = relativeOutputPath(remotePath);
  const filename = posix.basename(relative);
  const dir = posix.dirname(relative);
  return { filename, subfolder: dir === "." ? "" : dir };
}

export function remoteOutputPath(filename: string, subfolder: string): string {
  const relative = joinRelative(filename, subfolder);
  return `${COMFY_OUTPUT_ROOT}/${relative}`;
}

export async function listOutputImages(env: GpuSshEnv): Promise<{ images: OutputImage[]; truncated: boolean }> {
  const command = `find ${shq(COMFY_OUTPUT_ROOT)} -type f \\( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.webp' -o -iname '*.gif' \\) -printf '%T@\\t%s\\t%P\\n'`;
  const result = await sshExec(env, command, { timeoutMs: 30_000, maxBytes: 512 * 1024 });
  if (result.code !== 0 && !result.stdout.trim()) {
    throw new Error(result.stderr || "Could not list the ComfyUI output folder.");
  }
  const images: OutputImage[] = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [mtimeText, sizeText, relative] = line.split("\t");
    if (!relative || !IMAGE_EXT.test(relative)) continue;
    if (relative.split("/").some((part) => part.startsWith("."))) continue;
    const remotePath = remoteOutputPathFromRelative(relative);
    const split = splitRemoteOutput(remotePath);
    images.push({
      filename: split.filename,
      subfolder: split.subfolder,
      remotePath,
      bytes: Number(sizeText) || 0,
      mtime: Number(mtimeText) || 0,
    });
  }
  images.sort((a, b) => b.mtime - a.mtime);
  const truncated = result.truncated || images.length > LIST_LIMIT;
  return { images: images.slice(0, LIST_LIMIT), truncated };
}

export async function readOutputImage(
  env: GpuSshEnv,
  filename: string,
  subfolder: string,
): Promise<{ bytes: Buffer; contentType: string; filename: string }> {
  const remotePath = remoteOutputPath(filename, subfolder);
  const result = await sshExecBuffer(env, `base64 -w 0 -- ${shq(remotePath)}`, {
    timeoutMs: 60_000,
    maxBytes: Math.ceil(MAX_IMAGE_BYTES * 1.4) + 1024,
  });
  if (result.truncated) throw new Error(`${filename} is larger than the gallery download limit.`);
  if (result.code !== 0) throw new Error(result.stderr || `${filename} could not be read.`);
  const bytes = Buffer.from(result.stdout.toString("utf8").replace(/\s+/g, ""), "base64");
  if (bytes.length === 0) throw new Error(`${filename} is empty.`);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${filename} is larger than the gallery download limit.`);
  return { bytes, contentType: contentType(filename), filename };
}

export async function deleteOutputImage(env: GpuSshEnv, filename: string, subfolder: string): Promise<void> {
  await deleteOutputImages(env, [{ filename, subfolder }]);
}

export async function deleteOutputImages(
  env: GpuSshEnv,
  images: Array<{ filename: string; subfolder: string }>,
): Promise<void> {
  if (images.length === 0) throw new Error("No images selected.");
  const targets = images.map((image) => remoteOutputPath(image.filename, image.subfolder));
  const script = [
    "import os,sys,json",
    `root=os.path.realpath(${JSON.stringify(COMFY_OUTPUT_ROOT)})`,
    `targets=json.loads(${JSON.stringify(JSON.stringify(targets))})`,
    "for raw in targets:",
    "    target=os.path.realpath(raw)",
    "    if target!=root and not target.startswith(root+os.sep):",
    "        sys.exit('outside')",
    "    if not os.path.isfile(target):",
    "        sys.exit('missing')",
    "    os.remove(target)",
    "print('DELETED')",
  ].join("\n");
  const result = await sshExec(env, `/root/miniconda3/bin/python - <<'PY'\n${script}\nPY`, {
    timeoutMs: 30_000,
    maxBytes: 4_096,
  });
  if (result.code !== 0 || !result.stdout.includes("DELETED")) {
    throw new Error(result.stderr || result.stdout || "Selected images were not deleted.");
  }
}

export async function outputFileExists(env: GpuSshEnv, remotePath: string): Promise<boolean> {
  const relative = relativeOutputPath(remotePath);
  const path = `${COMFY_OUTPUT_ROOT}/${relative}`;
  const result = await sshExec(env, `test -f ${shq(path)} && echo YES || echo NO`, {
    timeoutMs: 15_000,
    maxBytes: 1_024,
  });
  return result.stdout.trim() === "YES";
}

function remoteOutputPathFromRelative(relative: string): string {
  const normalized = posix.normalize(relative).replace(/^\/+/, "");
  if (!normalized || normalized.startsWith("..") || normalized.includes("/../")) {
    throw new Error("Output path is outside the ComfyUI output folder.");
  }
  return `${COMFY_OUTPUT_ROOT}/${normalized}`;
}

function relativeOutputPath(remotePath: string): string {
  const normalized = posix.normalize(remotePath);
  const prefix = `${COMFY_OUTPUT_ROOT}/`;
  if (!normalized.startsWith(prefix)) {
    throw new Error(`Image path must stay inside ${COMFY_OUTPUT_ROOT}.`);
  }
  const relative = normalized.slice(prefix.length);
  if (!relative || relative.split("/").some((part) => part === ".." || part === "")) {
    throw new Error(`Image path must stay inside ${COMFY_OUTPUT_ROOT}.`);
  }
  if (!IMAGE_EXT.test(relative)) throw new Error("Only image files in the output folder can be opened.");
  return relative;
}

function joinRelative(filename: string, subfolder: string): string {
  if (!filename || filename.includes("/") || filename.includes("\\") || filename === "." || filename === "..") {
    throw new Error("filename must be a single image name.");
  }
  if (!IMAGE_EXT.test(filename)) throw new Error("Only image files in the output folder can be opened.");
  const folder = subfolder.trim().replace(/^\/+|\/+$/g, "");
  if (!folder) return filename;
  if (folder.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
    throw new Error("subfolder must stay inside the output folder.");
  }
  return `${folder}/${filename}`;
}

function contentType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}
