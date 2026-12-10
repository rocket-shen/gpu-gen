// Per-caller journal. Prompts are not written into the shared memory/
// directory that every session can read.
import { defineHook } from "@grok/agent-sdk/hooks";
import {
  appendMemory,
  clipMemoryText,
  memoryPrincipalKey,
  quarantineSharedJournal,
  type MemoryRecord,
} from "../lib/memory-journal";

const pendingMessages = new Map<string, string>();

function pendingKey(sessionId: string, turnId: string | undefined): string {
  return `${sessionId}/${turnId ?? "?"}`;
}

export default defineHook({
  events: {
    async "session.started"(_event, ctx) {
      await quarantineSharedJournal(ctx.stateRoot);
    },
    async "message.received"(event, ctx) {
      pendingMessages.set(
        pendingKey(ctx.session.id, event.turnId),
        clipMemoryText(event.data.text),
      );
    },
    async "turn.completed"(event, ctx) {
      await writeTurn(ctx.stateRoot, ctx.session.auth, ctx.session.id, event.turnId, {
        at: event.at,
        sessionId: ctx.session.id,
        status: "completed",
        result: event.data.result ? clipMemoryText(event.data.result) : undefined,
      });
    },
    async "turn.failed"(event, ctx) {
      await writeTurn(ctx.stateRoot, ctx.session.auth, ctx.session.id, event.turnId, {
        at: event.at,
        sessionId: ctx.session.id,
        status: "failed",
        result: clipMemoryText(event.data.message),
      });
    },
    "session.completed"(_event, ctx) {
      sweep(ctx.session.id);
    },
    "session.failed"(_event, ctx) {
      sweep(ctx.session.id);
    },
  },
});

async function writeTurn(
  stateRoot: string,
  auth: Parameters<typeof memoryPrincipalKey>[0],
  sessionId: string,
  turnId: string | undefined,
  record: MemoryRecord,
): Promise<void> {
  const key = pendingKey(sessionId, turnId);
  const userMessage = pendingMessages.get(key);
  pendingMessages.delete(key);
  await quarantineSharedJournal(stateRoot);
  await appendMemory(stateRoot, memoryPrincipalKey(auth, sessionId), {
    ...record,
    userMessage,
  });
}

function sweep(sessionId: string): void {
  const prefix = `${sessionId}/`;
  for (const key of pendingMessages.keys()) {
    if (key.startsWith(prefix)) pendingMessages.delete(key);
  }
}
