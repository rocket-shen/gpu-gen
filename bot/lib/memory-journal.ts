import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rename,
} from "node:fs/promises";
import { join } from "node:path";
import type { AuthContext } from "@grok/agent-sdk";

const SHARED_DIR = "memory";
const PRIVATE_ROOT = "private-memory";
const LEGACY_DIR = "_legacy-shared";
const MAX_TEXT = 2_000;

const SESSION_SCOPED_PRINCIPALS = new Set(["anonymous", "bearer", "webhook"]);

const appendChains = new Map<string, Promise<void>>();

export type MemoryRecord = {
  at: string;
  sessionId: string;
  status: "completed" | "failed";
  userMessage?: string;
  result?: string;
};

export function memoryPrincipalKey(auth: AuthContext | null, sessionId: string): string {
  const userId = auth?.attributes?.user_id?.trim();
  const principal = auth?.principalId?.trim() ?? "";
  const raw = userId
    ? `${auth?.authenticator ?? "user"}:${userId}`
    : principal && !SESSION_SCOPED_PRINCIPALS.has(principal)
      ? principal
      : `session:${sessionId}`;
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 80);
  return cleaned || "unknown";
}

export function privateJournalPath(stateRoot: string, principalKey: string): string {
  return join(stateRoot, PRIVATE_ROOT, principalKey, "journal.jsonl");
}

/** Move the shared journal out of the directory every session can read. */
export async function quarantineSharedJournal(stateRoot: string): Promise<void> {
  const shared = join(stateRoot, SHARED_DIR);
  let names: string[];
  try {
    names = await readdir(shared);
  } catch {
    return;
  }
  const journals = names.filter(
    (name) => name === "journal.jsonl" || /^journal-.*\.jsonl$/.test(name),
  );
  if (journals.length === 0) return;
  const destDir = join(stateRoot, PRIVATE_ROOT, LEGACY_DIR);
  await mkdir(destDir, { recursive: true });
  for (const name of journals) {
    const dest = join(destDir, `${Date.now()}-${name}`);
    try {
      await rename(join(shared, name), dest);
    } catch (error) {
      console.warn(
        `[gpu-gen] could not quarantine shared memory ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export async function appendMemory(
  stateRoot: string,
  principalKey: string,
  record: MemoryRecord,
): Promise<void> {
  const path = privateJournalPath(stateRoot, principalKey);
  const prior = appendChains.get(path) ?? Promise.resolve();
  const next = prior.catch(() => undefined).then(async () => {
    await mkdir(join(stateRoot, PRIVATE_ROOT, principalKey), { recursive: true });
    await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
  });
  appendChains.set(path, next);
  await next;
}

export async function readMemory(
  stateRoot: string,
  principalKey: string,
  limit: number,
): Promise<MemoryRecord[]> {
  let raw: string;
  try {
    raw = await readFile(privateJournalPath(stateRoot, principalKey), "utf8");
  } catch {
    return [];
  }
  const records: MemoryRecord[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as MemoryRecord);
    } catch {
      // skip a malformed line
    }
  }
  return records.slice(-limit);
}

export function clipMemoryText(text: string): string {
  return text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT)}…`;
}
