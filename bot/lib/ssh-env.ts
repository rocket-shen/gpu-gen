import { readFileSync } from "node:fs";
import { join } from "node:path";

export type GpuSshEnv = {
  host: string;
  port: number;
  user: string;
  password: string;
  /** Optional read-only allowlist for gpu_files. Empty until GPU_PROJECT_ROOTS is set. */
  projectRoots: string[];
};

const REQUIRED = [
  "GPU_SSH_HOST",
  "GPU_SSH_PORT",
  "GPU_SSH_USER",
  "GPU_SSH_PASSWORD",
] as const;

export function loadSshEnv(stateRoot: string): GpuSshEnv {
  const filePath = join(stateRoot, "ssh.env");
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    throw new Error(
      `Missing SSH env file at ${filePath}. Create it with GPU_SSH_HOST, GPU_SSH_PORT, GPU_SSH_USER, and GPU_SSH_PASSWORD.`,
    );
  }

  const parsed = parseEnv(raw);
  const missing = REQUIRED.filter((key) => !parsed[key]);
  if (missing.length > 0) {
    throw new Error(`SSH env file is missing keys: ${missing.join(", ")}.`);
  }

  const port = Number(parsed.GPU_SSH_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("GPU_SSH_PORT must be an integer between 1 and 65535.");
  }

  return {
    host: parsed.GPU_SSH_HOST,
    port,
    user: parsed.GPU_SSH_USER,
    password: parsed.GPU_SSH_PASSWORD,
    projectRoots: (parsed.GPU_PROJECT_ROOTS ?? "")
      .split(",")
      .map((item) => item.trim().replace(/\/+$/, ""))
      .filter((item) => item.startsWith("/") && item.length > 1),
  };
}

export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join("***");
  }
  return out;
}

export function parseEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const text = raw.replace(/^\uFEFF/, "");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}