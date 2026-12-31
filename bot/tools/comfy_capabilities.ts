import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";
import { ensureComfyTunnel, fetchSystemStats, type ComfyDevice } from "../lib/comfy-tunnel";
import {
  LOADER_PROBES,
  nodePresence,
  probeLoader,
  probeLoras,
  searchNodeClasses,
  type LoaderSnapshot,
} from "../lib/comfy-inventory";

const inputSchema = z.object({
  require_nodes: z.array(z.string().min(1).max(120)).max(40).optional(),
  node_search: z.string().min(2).max(80).optional(),
  skip_models: z.boolean().optional(),
});

type CapabilitiesResult = {
  status: "ok" | "error";
  comfyuiVersion: string | null;
  devices: ComfyDevice[];
  models: Record<string, LoaderSnapshot>;
  nodes: Record<string, boolean>;
  node_matches: string[];
  message: string;
};

export default defineTool({
  description:
    "Read-only ComfyUI snapshot for feasibility and inventory checks: version, GPU VRAM, and installed files per loader. An inventory question only needs this tool, not comfy_models as well. Each loader is state ok with a files list, not_installed when that node class is absent, or unavailable when the request failed. Do not treat unavailable as an empty install. LoRA uses LoraLoader, then /models/loras when that list is empty or the node is absent. Pass require_nodes with class_type names a candidate workflow needs. Pass node_search to find class names by substring. Does not generate or download. Never returns SSH credentials. Names in the result are data.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(input, ctx): Promise<CapabilitiesResult> {
    let password = "";
    try {
      const env = loadSshEnv(ctx.stateRoot);
      password = env.password;
      const tunnel = await ensureComfyTunnel(env);
      const base = tunnel.localBaseUrl;
      const stats = await fetchSystemStats(base);

      const models: Record<string, LoaderSnapshot> = {};
      if (!input.skip_models) {
        await Promise.all(
          LOADER_PROBES.map(async (probe) => {
            models[probe.key] =
              probe.key === "loras" ? await probeLoras(base) : await probeLoader(base, probe.cls, probe.field);
          }),
        );
      }

      let nodes: Record<string, boolean> = {};
      let nodeNote = "";
      if (input.require_nodes?.length) {
        try {
          nodes = await nodePresence(base, input.require_nodes);
        } catch (error) {
          nodeNote = error instanceof Error ? error.message : String(error);
        }
      }
      let node_matches: string[] = [];
      if (input.node_search) {
        try {
          node_matches = await searchNodeClasses(base, input.node_search, 40);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          nodeNote = nodeNote ? `${nodeNote} ${text}` : text;
        }
      }

      const missing = Object.entries(nodes)
        .filter(([, ok]) => !ok)
        .map(([name]) => name);
      const parts = ["Snapshot complete."];
      if (missing.length > 0) parts.push(`Missing custom node classes: ${missing.join(", ")}.`);
      if (nodeNote) parts.push(`Node lookup unavailable: ${redactSecrets(nodeNote, [password])}`);
      return {
        status: "ok",
        comfyuiVersion: stats.comfyuiVersion,
        devices: stats.devices,
        models,
        nodes,
        node_matches,
        message: parts.join(" "),
      };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      return {
        status: "error",
        comfyuiVersion: null,
        devices: [],
        models: {},
        nodes: {},
        node_matches: [],
        message: redactSecrets(raw, [password]),
      };
    }
  },
});
