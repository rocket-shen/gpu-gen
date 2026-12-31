import { spawn } from "node:child_process";
import { redactSecrets, type GpuSshEnv } from "./ssh-env";
import { writeAskpassCmd } from "./comfy-tunnel";

export type SshExecResult = {
  stdout: string;
  stderr: string;
  code: number | null;
  truncated: boolean;
};

export type RemoteAction = "list" | "tree" | "read" | "search";

/**
 * POSIX single-quote escaping. The remote command is parsed by the login
 * shell, so every interpolated path or pattern must go through this.
 */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * grep exits 1 when nothing matches. That is an empty result, not a failure.
 * Any action that already produced stdout is kept, including a pipeline
 * stopped by head.
 */
export function interpretRemoteExit(
  action: RemoteAction,
  code: number | null,
  stdout: string,
  stderr: string,
): { ok: true; empty: boolean } | { ok: false; message: string } {
  if (stdout.length > 0) return { ok: true, empty: false };
  if (code === 0) return { ok: true, empty: true };
  if (action === "search" && code === 1) return { ok: true, empty: true };
  const detail = stderr.trim();
  return { ok: false, message: detail || `Remote command exited with ${code}.` };
}

let sshQueue: Promise<void> = Promise.resolve();

/**
 * Run one command on the GPU server over SSH.
 * Calls run one at a time so parallel tool calls do not stampede the
 * server or the askpass file. The timeout starts when ssh is spawned.
 * Callers must pass a fixed command template, never a string supplied
 * by the model.
 */
export function sshExec(
  env: GpuSshEnv,
  remoteCommand: string,
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<SshExecResult> {
  const run = sshQueue.then(() => sshExecNow(env, remoteCommand, opts));
  sshQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Same queue as sshExec. Returns raw stdout bytes for image files. */
export function sshExecBuffer(
  env: GpuSshEnv,
  remoteCommand: string,
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<{ stdout: Buffer; stderr: string; code: number | null; truncated: boolean }> {
  const run = sshQueue.then(() => sshExecBufferNow(env, remoteCommand, opts));
  sshQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function sshExecNow(
  env: GpuSshEnv,
  remoteCommand: string,
  opts: { timeoutMs?: number; maxBytes?: number },
): Promise<SshExecResult> {
  return sshExecBufferNow(env, remoteCommand, opts).then((result) => ({
    stdout: redactSecrets(result.stdout.toString("utf8"), [env.password]),
    stderr: result.stderr,
    code: result.code,
    truncated: result.truncated,
  }));
}

function sshExecBufferNow(
  env: GpuSshEnv,
  remoteCommand: string,
  opts: { timeoutMs?: number; maxBytes?: number },
): Promise<{ stdout: Buffer; stderr: string; code: number | null; truncated: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxBytes = opts.maxBytes ?? 128 * 1024;
  const askpass = writeAskpassCmd();
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ssh",
      [
        "-T",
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
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=15",
        "-o",
        "RequestTTY=no",
        `${env.user}@${env.host}`,
        remoteCommand,
      ],
      {
        env: {
          ...process.env,
          GPU_SSH_PASSWORD: env.password,
          SSH_ASKPASS: askpass,
          SSH_ASKPASS_REQUIRE: "force",
          DISPLAY: process.env.DISPLAY || "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
      },
    );
    let out = Buffer.alloc(0);
    let err = "";
    let truncated = false;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`SSH command timed out after ${timeoutMs} ms.`));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      if (settled || out.length >= maxBytes) {
        truncated = true;
        child.kill();
        return;
      }
      const room = maxBytes - out.length;
      if (chunk.length > room) truncated = true;
      out = Buffer.concat([out, chunk.subarray(0, room)]);
      if (truncated) child.kill();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 8_192) err += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout: out,
        stderr: redactSecrets(err, [env.password]).trim(),
        code,
        truncated,
      });
    });
  });
}
