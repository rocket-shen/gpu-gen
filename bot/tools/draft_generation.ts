import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

const inputSchema = z.object({
  kind: z.enum(["image", "video"]),
  prompt: z.string().min(1),
  workflow: z.string().min(1).optional(),
});

type DraftGenerationResult = {
  status: "draft";
  kind: "image" | "video";
  prompt: string;
  workflow: string | null;
  message: string;
};

export default defineTool({
  description:
    "Record an image or video request when the user explicitly wants a draft and no generation. Does not contact ComfyUI, does not check whether the GPU is reachable, and does not generate media. Connectivity is comfy_ping only.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute({ kind, prompt, workflow }): Promise<DraftGenerationResult> {
    return {
      status: "draft",
      kind,
      prompt,
      workflow: workflow ?? null,
      message:
        "Draft recorded. ComfyUI was not queried and nothing was generated. This result says nothing about whether the GPU is reachable.",
    };
  },
});
