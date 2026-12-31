import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { rememberStateRoot } from "../lib/agent-state";
import { startComfy } from "../lib/comfy-start";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";
import type { ComfyDevice } from "../lib/comfy-tunnel";

const inputSchema = z.object({});

type ComfyStartToolResult = {
  status: "ok" | "error";
  alreadyRunning: boolean | null;
  started: boolean | null;
  comfyuiVersion: string | null;
  pytorchVersion: string | null;
  devices: ComfyDevice[];
  message: string;
};

export default defineTool({
  description:
    "Start ComfyUI on the GPU server when the machine is up and port 6006 is not serving ComfyUI. If ComfyUI already responds, leave it running and return its status. Uses the image launch flags: port 6006, latent preview. Does not generate an image or a video. Never returns SSH credentials.",
  execution: "server",
  effect: "write",
  dryRunResult: {
    status: "error",
    alreadyRunning: null,
    started: null,
    comfyuiVersion: null,
    pytorchVersion: null,
    devices: [],
    message: "Dry run: ComfyUI was not started.",
  },
  inputSchema,
  async execute(_input, ctx): Promise<ComfyStartToolResult> {
    if (ctx.session.purpose === "eval") {
      return fail("Eval session: ComfyUI was not started.");
    }
    try {
      rememberStateRoot(ctx.stateRoot);
      const env = loadSshEnv(ctx.stateRoot);
      const result = await startComfy(env);
      const gpuNames = result.stats.devices.map((device) => device.name).join(", ");
      const lead = result.alreadyRunning
        ? "ComfyUI was already running."
        : result.started
          ? "ComfyUI started."
          : "ComfyUI was already starting.";
      return {
        status: "ok",
        alreadyRunning: result.alreadyRunning,
        started: result.started,
        comfyuiVersion: result.stats.comfyuiVersion,
        pytorchVersion: result.stats.pytorchVersion,
        devices: result.stats.devices,
        message: gpuNames ? `${lead} Devices: ${gpuNames}.` : `${lead} No GPU devices were listed.`,
      };
    } catch (error) {
      let secret = "";
      try {
        secret = loadSshEnv(ctx.stateRoot).password;
      } catch {
        // The env file itself may be the failure.
      }
      const raw = error instanceof Error ? error.message : String(error);
      return fail(redactSecrets(raw, [secret]));
    }
  },
});

function fail(message: string): ComfyStartToolResult {
  return {
    status: "error",
    alreadyRunning: null,
    started: null,
    comfyuiVersion: null,
    pytorchVersion: null,
    devices: [],
    message,
  };
}
