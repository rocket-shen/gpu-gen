import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { rememberStateRoot } from "../lib/agent-state";
import { galleryBaseUrl, listOutputImages, outputLinks } from "../lib/comfy-output";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";

const inputSchema = z.object({});

export default defineTool({
  description:
    "List recent images that stayed in the GPU ComfyUI output folder and return the gallery link. The gallery lets the user view, download, or delete those files. Does not copy images to the local outputs directory. Never returns SSH credentials.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(_input, ctx) {
    rememberStateRoot(ctx.stateRoot);
    try {
      const env = loadSshEnv(ctx.stateRoot);
      const listed = await listOutputImages(env);
      const images = listed.images.slice(0, 12).map((image) => ({
        filename: image.filename,
        subfolder: image.subfolder,
        remotePath: image.remotePath,
        ...outputLinks(image),
      }));
      return {
        status: "ok" as const,
        galleryUrl: galleryBaseUrl(),
        count: listed.images.length,
        truncated: listed.truncated,
        images,
        message: `Output gallery: ${galleryBaseUrl()}`,
      };
    } catch (error) {
      let secret = "";
      try {
        secret = loadSshEnv(ctx.stateRoot).password;
      } catch {
        secret = "";
      }
      const raw = error instanceof Error ? error.message : String(error);
      return {
        status: "error" as const,
        galleryUrl: galleryBaseUrl(),
        count: 0,
        truncated: false,
        images: [],
        message: redactSecrets(raw, [secret]),
      };
    }
  },
});
