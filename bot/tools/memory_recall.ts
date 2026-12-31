import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import {
  memoryPrincipalKey,
  quarantineSharedJournal,
  readMemory,
} from "../lib/memory-journal";

const inputSchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
});

export default defineTool({
  description:
    "Read this caller's own prior turns. Memory is isolated by caller. It does not return another user's prompts. The shared memory/ directory is not a journal.",
  execution: "server",
  effect: "read",
  inputSchema,
  async execute(input, ctx) {
    await quarantineSharedJournal(ctx.stateRoot);
    const records = await readMemory(
      ctx.stateRoot,
      memoryPrincipalKey(ctx.session.auth, ctx.session.id),
      input.limit ?? 20,
    );
    return {
      status: "ok" as const,
      count: records.length,
      records,
      message:
        records.length > 0
          ? `Loaded ${records.length} memory entry(ies) for this caller.`
          : "No memory entries for this caller yet.",
    };
  },
});