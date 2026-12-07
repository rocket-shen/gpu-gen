import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { listRecipes } from "../lib/recipes";

const inputSchema = z.object({
  workflow: z.string().min(1).optional(),
  limit: z.number().int().positive().max(50).optional(),
});

export default defineTool({
  description:
    "List previously saved, highly rated generation recipes, newest first. Optionally filter by workflow. Use before filling the parameter table, or when the user asks to reuse a good recipe.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(input, ctx) {
    const recipes = listRecipes(ctx.stateRoot, {
      workflow: input.workflow,
      limit: input.limit,
    });
    return {
      status: "ok" as const,
      count: recipes.length,
      recipes,
      message:
        recipes.length > 0
          ? `Found ${recipes.length} saved recipe(s).`
          : "No saved recipes yet.",
    };
  },
});