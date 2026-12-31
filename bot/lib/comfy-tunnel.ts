import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { redactSecrets, type GpuSshEnv } from "./ssh-env";

const LOCAL_HOST = "127.0.0.1";
const LOCAL_PORT = 16006;
const REMOTE_COMFY_HOST = "127.0.0.1";
export const COMFY_REMOTE_PORT = 6006;
const REMOTE_COMFY_PORT = COMFY_REMOTE_PORT;
const CONNECT_TIMEOUT_MS = 30_000;
const TUNNEL_FAILURE_MS = 20_000;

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
let tunnelCleanupRegistered = false;
let tunnelInflight: Promise<{ localBaseUrl: string; reused: boolean }> | null = null;
let tunnelFailure: { key: string; at: number; message: string } | null = null;

export function comfyTunnelRefusal(stderr: string): boolean {
  return /connection refused|connect failed/i.test(stderr);
}

function tunnelKey(env: GpuSshEnv): string {
  return `${env.user}@${env.host}:${env.port}`;
}

function isLiveTunnel(child: ChildProcess | null): child is ChildProcess {
  return child !== null && child.exitCode === null && child.signalCode === null;
}

function killTunnelChild(): void {
  const child = tunnelChild;
  if (!isLiveTunnel(child)) return;
  try {
    child.kill();
  } catch {
    // Already exited between the check and the signal.
  }
}

function registerTunnelCleanup(): void {
  if (tunnelCleanupRegistered) return;
  tunnelCleanupRegistered = true;
  process.on("exit", killTunnelChild);
  process.on("SIGINT", () => {
    killTunnelChild();
    process.exit(130);
  });
}

export function comfyLocalBaseUrl(): string {
  return `http://${LOCAL_HOST}:${LOCAL_PORT}`;
}

/** Drop the 20s refusal cache so a start can open a new tunnel immediately. */
export function clearComfyTunnelFailure(): void {
  tunnelFailure = null;
}

export function ensureComfyTunnel(
  env: GpuSshEnv,
): Promise<{ localBaseUrl: string; reused: boolean }> {
  const key = tunnelKey(env);
  if (tunnelFailure && tunnelFailure.key === key && Date.now() - tunnelFailure.at < TUNNEL_FAILURE_MS) {
    return Promise.reject(
      new Error(`${tunnelFailure.message} Repeated within 20s; not probed again.`),
    );
  }
  if (tunnelInflight) return tunnelInflight;
  tunnelInflight = openComfyTunnel(env)
    .then((handle) => {
      tunnelFailure = null;
      return handle;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      tunnelFailure = { key, at: Date.now(), message };
      throw error;
    })
    .finally(() => {
      tunnelInflight = null;
    });
  return tunnelInflight;
}

async function openComfyTunnel(env: GpuSshEnv): Promise<{ localBaseUrl: string; reused: boolean }> {
  const localBaseUrl = comfyLocalBaseUrl();
  if (await comfyIsUp(localBaseUrl)) {
    return { localBaseUrl, reused: true };
  }

  if (isLiveTunnel(tunnelChild)) {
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
  registerTunnelCleanup();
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
  tunnelChild = child;

  return () => redactSecrets(stderrChunks.join(""), [env.password]);
}

async function waitForComfy(
  localBaseUrl: string,
  password: string,
  getStderr: string | (() => string),
): Promise<void> {
  const child = tunnelChild;
  if (child && !isLiveTunnel(child)) {
    throw tunnelExitedError(password, getStderr);
  }

  let onExit: (() => void) | undefined;
  let settled = false;
  const outcome = new Promise<void>((resolve, reject) => {
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      settle();
    };

    if (child) {
      onExit = () => {
        finish(() => reject(tunnelExitedError(password, getStderr)));
      };
      child.once("exit", onExit);
    }

    const started = Date.now();
    const poll = async () => {
      while (!settled && Date.now() - started < CONNECT_TIMEOUT_MS) {
        const stderrNow = readStderr(getStderr);
        if (comfyTunnelRefusal(stderrNow)) {
          finish(() =>
            reject(
              new Error(
                redactSecrets(
                  `ComfyUI at ${localBaseUrl} refused the tunnel. ${stderrNow}`.trim(),
                  [password],
                ),
              ),
            ),
          );
          killTunnelChild();
          return;
        }
        if (await comfyIsUp(localBaseUrl)) {
          finish(() => resolve());
          return;
        }
        await delay(400);
      }
      if (settled) return;
      const stderr = readStderr(getStderr);
      finish(() =>
        reject(
          new Error(
            redactSecrets(
              `Timed out waiting for ComfyUI at ${localBaseUrl}. ${stderr}`.trim(),
              [password],
            ),
          ),
        ),
      );
    };
    void poll();
  });

  try {
    await outcome;
  } finally {
    if (child && onExit) child.off("exit", onExit);
  }
}

function readStderr(getStderr: string | (() => string)): string {
  return typeof getStderr === "function" ? getStderr() : getStderr;
}

function tunnelExitedError(
  password: string,
  getStderr: string | (() => string),
): Error {
  const stderr = readStderr(getStderr);
  return new Error(
    redactSecrets(
      `SSH tunnel exited before ComfyUI responded. ${stderr || "No SSH output."}`.trim(),
      [password],
    ),
  );
}

let askpassReady: string | null = null;

export function writeAskpassCmd(): string {
  if (askpassReady) return askpassReady;
  const askpassJs = join(dirname(fileURLToPath(import.meta.url)), "ssh-askpass.cjs");
  const cmdPath = join(tmpdir(), `gpu-gen-ssh-askpass-${process.pid}.cmd`);
  const nodePath = process.execPath;
  const body = `@echo off\r\n"${nodePath}" "${askpassJs}"\r\n`;
  let current = "";
  try {
    current = readFileSync(cmdPath, "utf8");
  } catch {
    current = "";
  }
  if (current !== body) writeFileSync(cmdPath, body, "utf8");
  askpassReady = cmdPath;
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