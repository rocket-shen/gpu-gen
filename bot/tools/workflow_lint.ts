import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";
import { ensureComfyTunnel } from "../lib/comfy-tunnel";
import { installedClassNames, probeLoader, probeLoras, type LoaderSnapshot } from "../lib/comfy-inventory";
import { inspectWorkflowEntry, listedFile, type TemplateFacts } from "../lib/workflow-lint";
import { findWorkflow, WORKFLOW_CATALOG, type WorkflowEntry } from "../lib/workflows/catalog";

const inputSchema = z.object({
  workflow: z.string().min(1).optional(),
});

type MissingFile = { role: "unet" | "clip" | "vae" | "lora"; name: string };

type LintRow = {
  id: string;
  missing_nodes: string[];
  missing_files: MissingFile[];
  unchecked: string[];
  errors: string[];
};

type LintResult = {
  status: "ok" | "error";
  workflows: LintRow[];
  message: string;
};

export default defineTool({
  description:
    "Read-only check that a registered workflow's class_type values and template model filenames exist on the running ComfyUI. Does not queue a prompt or generate. Pass a workflow id, or omit it to check every executable workflow. If ComfyUI is unreachable, the result says so and does not report files as missing. Static binding errors are reported without a connection. Does not register workflows and never returns SSH credentials.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(input, ctx): Promise<LintResult> {
    let targets: WorkflowEntry[];
    try {
      targets = input.workflow
        ? [findWorkflow(input.workflow)]
        : WORKFLOW_CATALOG.filter((item) => item.execution !== "reference");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { status: "error", workflows: [], message };
    }
    const facts = new Map<string, TemplateFacts>();
    const staticRows: LintRow[] = [];
    for (const workflow of targets) {
      let inspected: TemplateFacts;
      try {
        inspected = inspectWorkflowEntry(workflow);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        staticRows.push({ id: workflow.id, missing_nodes: [], missing_files: [], unchecked: [], errors: [message] });
        continue;
      }
      facts.set(workflow.id, inspected);
      if (inspected.errors.length > 0) {
        staticRows.push({
          id: workflow.id,
          missing_nodes: [],
          missing_files: [],
          unchecked: [],
          errors: inspected.errors,
        });
      }
    }
    if (staticRows.length > 0) {
      return {
        status: "error",
        workflows: staticRows,
        message: "Workflow template or binding is invalid. ComfyUI was not queried.",
      };
    }

    let password = "";
    try {
      const env = loadSshEnv(ctx.stateRoot);
      password = env.password;
      const tunnel = await ensureComfyTunnel(env);
      const base = tunnel.localBaseUrl;
      const [classes, unet, clip, vae, loras] = await Promise.all([
        installedClassNames(base),
        probeLoader(base, "UNETLoader", "unet_name"),
        probeLoader(base, "CLIPLoader", "clip_name"),
        probeLoader(base, "VAELoader", "vae_name"),
        probeLoras(base),
      ]);
      const installed = new Set(classes);
      const rows = targets.map((workflow) =>
        compareOne(workflow.id, facts.get(workflow.id)!, installed, { unet, clip, vae, lora: loras }),
      );
      const problems = rows.some(
        (row) => row.missing_nodes.length > 0 || row.missing_files.length > 0 || row.errors.length > 0,
      );
      return {
        status: problems ? "error" : "ok",
        workflows: rows,
        message: problems
          ? "One or more template nodes or model files are missing on this ComfyUI."
          : "Registered workflow templates match this ComfyUI.",
      };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      return {
        status: "error",
        workflows: targets.map((workflow) => ({
          id: workflow.id,
          missing_nodes: [],
          missing_files: [],
          unchecked: ["connection"],
          errors: [],
        })),
        message: `ComfyUI was not checked. ${redactSecrets(raw, [password])}`,
      };
    }
  },
});

function compareOne(
  id: string,
  facts: TemplateFacts,
  installed: Set<string>,
  lists: Record<"unet" | "clip" | "vae" | "lora", LoaderSnapshot>,
): LintRow {
  const missing_nodes = facts.classes.filter((name) => !installed.has(name));
  const missing_files: MissingFile[] = [];
  const unchecked: string[] = [];
  const roles = [
    ["unet", facts.unets],
    ["clip", facts.clips],
    ["vae", facts.vaes],
    ["lora", facts.loras],
  ] as const;
  for (const [role, names] of roles) {
    const list = lists[role];
    if (list.state === "unavailable") {
      unchecked.push(role);
      continue;
    }
    const files = list.state === "ok" ? list.files : [];
    for (const name of names) {
      if (!listedFile(files, name)) missing_files.push({ role, name });
    }
  }
  return { id, missing_nodes, missing_files, unchecked, errors: [] };
}
