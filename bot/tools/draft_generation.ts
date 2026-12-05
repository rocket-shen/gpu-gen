import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

const inputSchema = z.object({
  kind: z.enum(["image", "video"]),
  prompt: z.string().min(1),
  workflow: z.string().min(1).optional(),
});

type DraftGenerationResult = {
  status: "not_connected";
  kind: "image" | "video";
  prompt: string;
  workflow: string | null;
  message: string;
};

export default defineTool({
  description:
    "Check an image or video generation request. Does not connect to a server and does not generate media.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute({ kind, prompt, workflow }): Promise<DraftGenerationResult> {
    return {
      status: "not_connected",
      kind,
      prompt,
      workflow: workflow ?? null,
      message: "ComfyUI is not connected. No image or video was generated.",
    };
  },
});
