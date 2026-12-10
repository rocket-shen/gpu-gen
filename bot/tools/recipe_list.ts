import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { listFailures, listRecipes } from "../lib/recipes";

const inputSchema = z.object({
  workflow: z.string().min(1).optional(),
  limit: z.number().int().positive().max(50).optional(),
  verdict: z.enum(["keep", "reject"]).optional(),
});

export default defineTool({
  description:
    "List saved generation recipes, newest first. The default verdict is keep: highly rated recipes only. Pass verdict reject to list failed attempts. Do not reuse a rejected recipe as the next default. Optionally filter by workflow.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(input, ctx) {
    const verdict = input.verdict ?? "keep";
    if (verdict === "reject") {
      const recipes = listFailures(ctx.stateRoot, {
        workflow: input.workflow,
        limit: input.limit,
      });
      return {
        status: "ok" as const,
        verdict,
        count: recipes.length,
        recipes,
        message:
          recipes.length > 0
            ? `Found ${recipes.length} rejected attempt(s). Do not reuse them as the next default.`
            : "No rejected attempts yet.",
      };
    }
    const recipes = listRecipes(ctx.stateRoot, {
      workflow: input.workflow,
      limit: input.limit,
    });
    return {
      status: "ok" as const,
      verdict,
      count: recipes.length,
      recipes,
      message:
        recipes.length > 0
          ? `Found ${recipes.length} saved recipe(s).`
          : "No saved recipes yet.",
    };
  },
});