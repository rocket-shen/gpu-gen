import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { redactSecrets, type GpuSshEnv } from "./ssh-env";

const LOCAL_HOST = "127.0.0.1";
const LOCAL_PORT = 16006;
const REMOTE_COMFY_HOST = "127.0.0.1";
const REMOTE_COMFY_PORT = 6006;
const CONNECT_TIMEOUT_MS = 30_000;

export type ComfyDevice = {
  name: string;
  type: string;
  vramTotalMb: number | null;
  vramFreeMb: number | null;
};

export type ComfyStats = {
  comfyuiVersion: string | null;
  pytorchVersion: string | null;
  devices: ComfyDevice[];
};

let tunnelChild: ChildProcess | null = null;

export function comfyLocalBaseUrl(): string {
  return `http://${LOCAL_HOST}:${LOCAL_PORT}`;
}

export async function ensureComfyTunnel(
  env: GpuSshEnv,
): Promise<{ localBaseUrl: string; reused: boolean }> {
  const localBaseUrl = comfyLocalBaseUrl();
  if (await comfyIsUp(localBaseUrl)) {
    return { localBaseUrl, reused: true };
  }

  if (tunnelChild && tunnelChild.exitCode === null) {
    await waitForComfy(localBaseUrl, env.password, "");
    return { localBaseUrl, reused: true };
  }

  const stderr = await startSshTunnel(env);
  await waitForComfy(localBaseUrl, env.password, stderr);
  return { localBaseUrl, reused: false };
}

export async function fetchSystemStats(localBaseUrl: string): Promise<ComfyStats> {
  const response = await fetch(`${localBaseUrl}/system_stats`, {
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`ComfyUI /system_stats returned HTTP ${response.status}.`);
  }
  const data = (await response.json()) as {
    system?: { comfyui_version?: unknown; pytorch_version?: unknown };
    devices?: Array<{
      name?: unknown;
      type?: unknown;
      vram_total?: unknown;
      vram_free?: unknown;
    }>;
  };
  return {
    comfyuiVersion: stringOrNull(data.system?.comfyui_version),
    pytorchVersion: stringOrNull(data.system?.pytorch_version),
    devices: (data.devices ?? []).map((device) => ({
      name: stringOrNull(device.name) ?? "unknown",
      type: stringOrNull(device.type) ?? "unknown",
      vramTotalMb: bytesToMb(device.vram_total),
      vramFreeMb: bytesToMb(device.vram_free),
    })),
  };
}

async function comfyIsUp(localBaseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${localBaseUrl}/system_stats`, {
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function startSshTunnel(env: GpuSshEnv): Promise<() => string> {
  const askpassCmd = writeAskpassCmd();
  const stderrChunks: string[] = [];
  const child = spawn(
    "ssh",
    [
      "-N",
      "-T",
      "-L",
      `${LOCAL_HOST}:${LOCAL_PORT}:${REMOTE_COMFY_HOST}:${REMOTE_COMFY_PORT}`,
      "-p",
      String(env.port),
      "-o",
      "BatchMode=no",
      "-o",
      "PreferredAuthentications=password",
      "-o",
      "PubkeyAuthentication=no",
      "-o",
      "KbdInteractiveAuthentication=no",
      "-o",
      "NumberOfPasswordPrompts=1",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      "RequestTTY=no",
      "-o",
      "ServerAliveInterval=30",
      "-o",
      "ServerAliveCountMax=3",
      `${env.user}@${env.host}`,
    ],
    {
      env: {
        ...process.env,
        GPU_SSH_PASSWORD: env.password,
        SSH_ASKPASS: askpassCmd,
        SSH_ASKPASS_REQUIRE: "force",
        DISPLAY: process.env.DISPLAY || "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    },
  );

  const collect = (chunk: Buffer) => {
    stderrChunks.push(chunk.toString("utf8"));
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  child.on("exit", () => {
    if (tunnelChild === child) tunnelChild = null;
  });
  tunnelChild = child;

  return () => redactSecrets(stderrChunks.join(""), [env.password]);
}

async function waitForComfy(
  localBaseUrl: string,
  password: string,
  getStderr: string | (() => string),
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < CONNECT_TIMEOUT_MS) {
    if (tunnelChild && tunnelChild.exitCode !== null) {
      const stderr = typeof getStderr === "function" ? getStderr() : getStderr;
      throw new Error(
        redactSecrets(
          `SSH tunnel exited before ComfyUI responded. ${stderr || "No SSH output."}`.trim(),
          [password],
        ),
      );
    }
    if (await comfyIsUp(localBaseUrl)) return;
    await delay(400);
  }
  const stderr = typeof getStderr === "function" ? getStderr() : getStderr;
  throw new Error(
    redactSecrets(
      `Timed out waiting for ComfyUI at ${localBaseUrl}. ${stderr}`.trim(),
      [password],
    ),
  );
}

function writeAskpassCmd(): string {
  const askpassJs = join(dirname(fileURLToPath(import.meta.url)), "ssh-askpass.cjs");
  const cmdPath = join(tmpdir(), "gpu-gen-ssh-askpass.cmd");
  const nodePath = process.execPath;
  const body = `@echo off\r\n"${nodePath}" "${askpassJs}"\r\n`;
  writeFileSync(cmdPath, body, "utf8");
  return cmdPath;
}

function bytesToMb(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value / (1024 * 1024));
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}