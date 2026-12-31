import { sshExec, shq } from "./ssh-exec";
import type { GpuSshEnv } from "./ssh-env";
import {
  COMFY_REMOTE_PORT,
  clearComfyTunnelFailure,
  ensureComfyTunnel,
  fetchSystemStats,
  type ComfyStats,
} from "./comfy-tunnel";

/** Matches /root/LaunchTool311 and the 启动.ipynb launch cell on this image. */
const COMFY_ROOT = "/root/autodl-tmp/ComfyUI";
const COMFY_PYTHON = "/root/miniconda3/bin/python";
const START_LOG = `${COMFY_ROOT}/user/comfy-agent-start.log`;
const START_TIMEOUT_MS = 120_000;
const POLL_MS = 2_000;

export type ComfyStartResult = {
  alreadyRunning: boolean;
  started: boolean;
  stats: ComfyStats;
};

let startInflight: Promise<ComfyStartResult> | null = null;

export function startComfy(env: GpuSshEnv): Promise<ComfyStartResult> {
  if (startInflight) return startInflight;
  startInflight = startComfyNow(env).finally(() => {
    startInflight = null;
  });
  return startInflight;
}

async function startComfyNow(env: GpuSshEnv): Promise<ComfyStartResult> {
  clearComfyTunnelFailure();
  const existing = await readStatsIfUp(env);
  if (existing) return { alreadyRunning: true, started: false, stats: existing };

  const remote = await remoteState(env);
  if (remote === "up") {
    const stats = await waitUntilUp(env);
    return { alreadyRunning: true, started: false, stats };
  }
  if (remote === "busy") {
    throw new Error(`Port ${COMFY_REMOTE_PORT} is taken, and it is not ComfyUI. Nothing was started.`);
  }
  if (remote === "starting") {
    const stats = await waitUntilUp(env);
    return { alreadyRunning: false, started: false, stats };
  }

  await spawnComfy(env);
  const stats = await waitUntilUp(env);
  return { alreadyRunning: false, started: true, stats };
}

async function readStatsIfUp(env: GpuSshEnv): Promise<ComfyStats | null> {
  try {
    const tunnel = await ensureComfyTunnel(env);
    return await fetchSystemStats(tunnel.localBaseUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isComfyDown(message)) return null;
    throw error;
  }
}

function isComfyDown(message: string): boolean {
  return /refused the tunnel|Timed out waiting for ComfyUI|Repeated within 20s/i.test(message);
}

async function remoteState(env: GpuSshEnv): Promise<"up" | "busy" | "starting" | "down"> {
  const port = String(COMFY_REMOTE_PORT);
  const command = [
    `if curl -sf --max-time 3 http://127.0.0.1:${port}/system_stats >/dev/null; then echo UP`,
    `elif ss -lnt | grep -q ':${port} '; then echo BUSY`,
    `elif ps -eo args= | grep -e ${shq(`[m]ain.py --port=${port}`)} >/dev/null; then echo STARTING`,
    "else echo DOWN",
    "fi",
  ].join("; ");
  const result = await sshExec(env, command, { timeoutMs: 20_000, maxBytes: 4_096 });
  const state = result.stdout.trim();
  if (state === "UP" || state === "BUSY" || state === "STARTING" || state === "DOWN") {
    return state.toLowerCase() as "up" | "busy" | "starting" | "down";
  }
  throw new Error(result.stderr || `Could not read ComfyUI state on port ${port}.`);
}

async function spawnComfy(env: GpuSshEnv): Promise<void> {
  const command = [
    `if test -x ${shq(COMFY_PYTHON)} && test -f ${shq(`${COMFY_ROOT}/main.py`)} && cd ${shq(COMFY_ROOT)}; then`,
    `setsid nohup ${shq(COMFY_PYTHON)} main.py --port=${COMFY_REMOTE_PORT} --preview-method=latent2rgb --preview-size=256 </dev/null >>${shq(START_LOG)} 2>&1 &`,
    "echo STARTED $!;",
    "else echo START_FAILED; exit 1; fi",
  ].join(" ");
  const result = await sshExec(env, command, { timeoutMs: 20_000, maxBytes: 4_096 });
  if (result.code !== 0 || !result.stdout.includes("STARTED")) {
    throw new Error(result.stderr || result.stdout || "ComfyUI start command failed.");
  }
}

async function waitUntilUp(env: GpuSshEnv): Promise<ComfyStats> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  const graceUntil = Date.now() + 10_000;
  let last = "ComfyUI did not become ready.";
  while (Date.now() < deadline) {
    clearComfyTunnelFailure();
    try {
      const tunnel = await ensureComfyTunnel(env);
      return await fetchSystemStats(tunnel.localBaseUrl);
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      if (!isComfyDown(last)) throw error;
    }
    const state = await remoteState(env);
    if (state === "down" && Date.now() >= graceUntil) {
      const log = await tailStartLog(env);
      throw new Error(`ComfyUI exited before it listened on port ${COMFY_REMOTE_PORT}. ${log}`.trim());
    }
    if (state === "busy") {
      throw new Error(`Port ${COMFY_REMOTE_PORT} is taken, and it is not ComfyUI. Nothing was started.`);
    }
    await delay(POLL_MS);
  }
  const log = await tailStartLog(env);
  throw new Error(`Timed out waiting for ComfyUI to start. ${last} ${log}`.trim());
}

async function tailStartLog(env: GpuSshEnv): Promise<string> {
  const result = await sshExec(env, `tail -n 20 ${shq(START_LOG)}`, {
    timeoutMs: 15_000,
    maxBytes: 8_192,
  });
  return result.stdout.trim();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
