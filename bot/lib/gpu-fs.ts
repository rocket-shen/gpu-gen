import { posix } from "node:path";

/** Files that must never be read, listed as content, or grepped, whatever the root. */
const DENY_NAME = [
  /^\.env(\..*)?$/i,
  /\.env$/i,
  /\.(pem|key|p12|pfx|crt|kdbx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^(\.netrc|\.git-credentials|\.pgpass|\.htpasswd|known_hosts|authorized_keys)$/i,
  /^(ssh|civitai|hf|huggingface)\.env$/i,
  /^(secrets?|credentials?)(\..*)?$/i,
  /^token(\.txt)?$/i,
];
const DENY_DIR = new Set([".ssh", ".gnupg", ".aws", ".kube"]);
/** Weights and binaries: list them, never print them. */
const BINARY_EXT = /\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|pkl|npz|npy|png|jpe?g|webp|gif|mp4|webm|zip|tar|gz|7z|so|exe)$/i;

export function isSecretPath(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  if (parts.some((part) => DENY_DIR.has(part))) return true;
  const base = parts[parts.length - 1] ?? "";
  return DENY_NAME.some((re) => re.test(base));
}

export function isBinaryPath(path: string): boolean {
  return BINARY_EXT.test(path);
}

export function withRoots(message: string, roots: readonly string[]): string {
  if (roots.length === 0 || message.includes("Allowed roots:")) return message;
  return `${message} Allowed roots: ${roots.join(", ")}.`;
}

/** Lexical check before touching the server. Returns a normalized path or throws. */
export function normalizeRemotePath(input: string, roots: readonly string[]): string {
  if (roots.length === 0) {
    throw new Error(
      "No readable roots configured. Add GPU_PROJECT_ROOTS=/abs/path1,/abs/path2 to ssh.env.",
    );
  }
  if (/[\0\r\n\t]/.test(input)) throw new Error(withRoots("Path contains control characters.", roots));
  if (!input.startsWith("/")) throw new Error(withRoots("Path must be absolute.", roots));
  const normalized = posix.normalize(input).replace(/\/+$/, "") || "/";
  if (!isUnderRoots(normalized, roots)) {
    throw new Error(withRoots("Path is outside the allowed roots.", roots));
  }
  if (isSecretPath(normalized)) {
    throw new Error(withRoots("Path looks like a credential file and is blocked.", roots));
  }
  return normalized;
}

export function isUnderRoots(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => path === root || path.startsWith(`${root}/`));
}

/**
 * Turn one multi-directory list transcript into model-facing text.
 * A path that fails realpath or escapes the roots becomes an ERROR line.
 * Other sections are kept. ##TRUNC means the remote listing was cut;
 * the note is placed at the top of that section so a partial list
 * cannot be read as the whole directory.
 */
export function assembleListReport(
  stdout: string,
  roots: readonly string[],
): { content: string; empty: boolean; truncated: boolean } {
  const blocks: string[] = [];
  let sawEntry = false;
  let truncated = false;
  let current: { lexical: string; real: string; rows: string[]; total: number | null } | null = null;

  const flush = () => {
    if (!current) return;
    const blocked = !current.real || !isUnderRoots(current.real, roots) || isSecretPath(current.real);
    if (blocked) {
      blocks.push(
        `ERROR ${current.lexical}: ${withRoots("Path resolves outside the allowed roots or to a blocked file.", roots)}`,
      );
    } else if (current.rows.length === 0) {
      blocks.push(`# ${current.real}`, "(empty)");
    } else {
      const note =
        current.total == null
          ? []
          : [
              `(truncated: showing ${current.rows.length} of ${current.total} entries, sorted by name. This is not the full directory. A name missing here may still exist. Call list again with glob set to the filename.)`,
            ];
      blocks.push(`# ${current.real}`, ...note, ...current.rows);
      sawEntry = true;
    }
    if (current.total != null) truncated = true;
    current = null;
  };

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("##ERR\t")) {
      flush();
      const parts = line.split("\t");
      const lexical = parts[1] ?? "";
      const message = parts.slice(2).join("\t") || "Path not found.";
      blocks.push(`ERROR ${lexical}: ${withRoots(message, roots)}`);
      continue;
    }
    if (line.startsWith("##BEGIN\t")) {
      flush();
      const parts = line.split("\t");
      current = { lexical: parts[1] ?? "", real: parts[2] ?? "", rows: [], total: null };
      continue;
    }
    if (line.startsWith("##TRUNC\t")) {
      const total = Number(line.split("\t")[1]);
      if (current && Number.isFinite(total)) current.total = total;
      continue;
    }
    if (line === "##END") {
      flush();
      continue;
    }
    if (current && line.length > 0) current.rows.push(line);
  }
  flush();
  return { content: blocks.join("\n"), empty: !sawEntry, truncated };
}

/** Defence in depth: mask obvious secrets in file text returned to the model. */
export function scrubText(text: string): string {
  return text.replace(
    /(\b(?:[\w-]*(?:password|passwd|secret|api[_-]?key|[_-]token)|token|bearer)\b["']?\s*[:=]\s*["']?)[^\s"',]+/gi,
    "$1***",
  );
}
