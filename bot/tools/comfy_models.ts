import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";
import { ensureComfyTunnel } from "../lib/comfy-tunnel";
import { listLoaderChoices } from "../lib/comfy-client";

const inputSchema = z.object({});

export default defineTool({
  description:
    "List UNET models, text encoders, VAEs, and LoRAs currently available in the connected ComfyUI. Call only before proposing a model, text-encoder, VAE, or LoRA that is not the template default, or when civitai_search will receive local_files. Do not call when keeping template defaults and skipping Civitai. Pass loras with the other names as civitai local_files. An inventory or feasibility question should call comfy_capabilities instead; it already includes these file lists. Never invent filenames that are not in this list. Never returns SSH credentials.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(_input, ctx) {
    try {
      const env = loadSshEnv(ctx.stateRoot);
      const tunnel = await ensureComfyTunnel(env);
      const choices = await listLoaderChoices(tunnel.localBaseUrl);
      return {
        status: "ok" as const,
        ...choices,
        message: `Found ${choices.models.length} model(s), ${choices.text_encoders.length} text encoder(s), ${choices.vaes.length} VAE(s), and ${choices.loras.length} LoRA(s).`,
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
        status: "error" as const,
        models: [] as string[],
        text_encoders: [] as string[],
        vaes: [] as string[],
        loras: [] as string[],
        message: redactSecrets(raw, [secret]),
      };
    }
  },
});