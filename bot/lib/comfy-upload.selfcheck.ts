import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertLocalImageFile } from "./comfy-upload";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function throws(fn: () => void, pattern: string): void {
  try {
    fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(pattern)) {
      throw new Error(`expected message containing ${JSON.stringify(pattern)} but got ${JSON.stringify(message)}`);
    }
    return;
  }
  throw new Error(`expected throw containing ${JSON.stringify(pattern)}`);
}

const root = mkdtempSync(join(tmpdir(), "gpu-gen-upload-"));
const state = join(root, ".agent-serve", "gpu-gen");
mkdirSync(state, { recursive: true });
const ok = join(root, "ok.png");
const hidden = join(state, "secret.png");
const sibling = join(root, ".agent-serve", "other.png");
writeFileSync(ok, Buffer.from([1]));
writeFileSync(hidden, Buffer.from([1]));
writeFileSync(sibling, Buffer.from([1]));

const allowed = assertLocalImageFile(ok, state);
assert(allowed.endsWith("ok.png"), "uploads a picture outside the state directory");
throws(() => assertLocalImageFile(hidden, state), "state directory");
throws(() => assertLocalImageFile(sibling, state), "state directory");
throws(() => assertLocalImageFile(join(root, "notes.txt"), state), "png");

console.log("comfy upload selfcheck ok");
