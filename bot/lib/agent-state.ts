import { existsSync } from "node:fs";
import { join } from "node:path";

let remembered: string | null = null;

export function rememberStateRoot(stateRoot: string): void {
  remembered = stateRoot;
}

/** Channel routes have no tool stateRoot. Prefer the last tool call, then the usual local layout. */
export function resolveStateRoot(): string {
  if (remembered) return remembered;
  const candidates = [
    join(process.cwd(), ".agent-serve", "gpu-gen"),
    join(process.cwd(), ".agent-serve"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "ssh.env"))) return dir;
  }
  throw new Error("SSH env is not available for the output gallery.");
}
