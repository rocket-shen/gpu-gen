import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";
import {
  ensureComfyTunnel,
  fetchSystemStats,
  type ComfyDevice,
} from "../lib/comfy-tunnel";

const inputSchema = z.object({});

type ComfyPingResult = {
  status: "ok" | "error";
  localBaseUrl: string | null;
  reusedTunnel: boolean | null;
  comfyuiVersion: string | null;
  pytorchVersion: string | null;
  devices: ComfyDevice[];
  message: string;
};

export default defineTool({
  description:
    "Check whether the GPU server and ComfyUI are reachable over the SSH tunnel. Does not generate an image or a video. Never returns SSH credentials.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(_input, ctx): Promise<ComfyPingResult> {
    try {
      const env = loadSshEnv(ctx.stateRoot);
      const tunnel = await ensureComfyTunnel(env);
      const stats = await fetchSystemStats(tunnel.localBaseUrl);
      const gpuNames = stats.devices.map((device) => device.name).join(", ");
      return {
        status: "ok",
        localBaseUrl: tunnel.localBaseUrl,
        reusedTunnel: tunnel.reused,
        comfyuiVersion: stats.comfyuiVersion,
        pytorchVersion: stats.pytorchVersion,
        devices: stats.devices,
        message: gpuNames
          ? `SSH tunnel is up and ComfyUI responded. Devices: ${gpuNames}.`
          : "SSH tunnel is up and ComfyUI responded, but no GPU devices were listed.",
      };
    } catch (error) {
        let secret = "";
        try {
            secret = loadSshEnv(ctx.stateRoot).password;
        } catch {
            // The env file itself may be the failure.
        }  
      const raw = error instanceof Error ? error.message : String(error);
      return {
        status: "error",
        localBaseUrl: null,
        reusedTunnel: null,
        comfyuiVersion: null,
        pytorchVersion: null,
        devices: [],
        message: redactSecrets(raw, []),
      };
    }
  },
});