import { matchLocalFile } from "./civitai";
import { comfyTunnelRefusal } from "./comfy-tunnel";
import { comboOptions } from "./comfy-inventory";
import { assembleListReport, isBinaryPath, isSecretPath, normalizeRemotePath, scrubText } from "./gpu-fs";
import { repoPackaging } from "./huggingface";
import { interpretRemoteExit, shq } from "./ssh-exec";
import { listCommand } from "../tools/gpu_files";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function eq(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
  }
}

function throws(fn: () => void, pattern: RegExp, message: string): void {
  try {
    fn();
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (!pattern.test(text)) throw new Error(`${message}: ${text}`);
    return;
  }
  throw new Error(`${message}: did not throw`);
}

const roots = ["/data/comfy"];

throws(() => normalizeRemotePath("/allowed/../etc/passwd", roots), /outside/, "parent escape");
throws(
  () => normalizeRemotePath("data/comfy", roots),
  /absolute[\s\S]*Allowed roots: \/data\/comfy/,
  "relative path names the roots",
);
throws(() => normalizeRemotePath("/data/comfy/a\nb", roots), /control/, "newline");
throws(() => normalizeRemotePath("/data/comfy-evil", roots), /outside/, "prefix sibling");
throws(() => normalizeRemotePath("/data/comfy/foo/../../etc/passwd", roots), /outside/, "nested escape");
throws(() => normalizeRemotePath("/data/comfy/.env", roots), /credential/, ".env");
throws(() => normalizeRemotePath("/data/comfy/id_rsa", roots), /credential/, "id_rsa");
throws(() => normalizeRemotePath("/data/comfy/.ssh/config", roots), /credential/, ".ssh");
throws(() => normalizeRemotePath("/tmp/models", []), /GPU_PROJECT_ROOTS/, "empty roots");

eq(normalizeRemotePath("/data/comfy/./models/", roots), "/data/comfy/models", "dot and trailing slash");
const weight = normalizeRemotePath("/data/comfy/models/a.safetensors", roots);
assert(isBinaryPath(weight), "safetensors is binary");
assert(!isSecretPath(weight), "safetensors is not a credential");

const scrubbed = scrubText("port=22\nHF_TOKEN=hf_secretvalue\nname=ok");
assert(!scrubbed.includes("hf_secretvalue"), "token value removed");
assert(scrubbed.includes("HF_TOKEN=***"), "token key kept");
assert(scrubbed.includes("name=ok"), "unrelated line kept");

const quoted = shq("/data/o'brien");
eq(quoted, `'/data/o'\\''brien'`, "posix quote");
assert(isOneShellWord(quoted), "quoted path is one shell word");
eq(shq("/data/comfy"), "'/data/comfy'", "plain quote");

const noMatch = interpretRemoteExit("search", 1, "", "");
assert(noMatch.ok && noMatch.empty, "grep without matches is empty");
const found = interpretRemoteExit("search", 0, "hit\n", "");
assert(found.ok && !found.empty, "grep hit is content");
const grepError = interpretRemoteExit("search", 2, "", "grep: bad");
assert(!grepError.ok, "grep exit 2 is an error");
const emptyDir = interpretRemoteExit("list", 0, "", "");
assert(emptyDir.ok && emptyDir.empty, "empty directory is ok");
const readFail = interpretRemoteExit("read", 1, "", "sed: bad");
assert(!readFail.ok, "read failure stays an error");

eq(
  comboOptions([["a.safetensors", "b.safetensors"], { tooltip: "x" }]).join(","),
  "a.safetensors,b.safetensors",
  "legacy combo",
);
eq(comboOptions(["COMBO", { options: ["c.safetensors"] }]).join(","), "c.safetensors", "new combo");
eq(comboOptions(["STRING", { default: "" }]).length, 0, "non-combo widget");

eq(repoPackaging(["weights/model.safetensors"]), "single_file", "single file weight");
eq(repoPackaging(["model_index.json", "transformer/diffusion_pytorch_model.safetensors.index.json"]), "diffusers", "diffusers layout");
eq(repoPackaging(["weights.safetensors", "model_index.json"]), "single_file", "weight wins over diffusers");
eq(repoPackaging(["README.md"]), "unknown", "no weights");

const local = ["qwen-image-2.1-UC-fp8.safetensors"];
eq(matchLocalFile("Qwen-Image-2.1-UC-fp8.safetensors", local).localMatch, "exact", "separator-insensitive exact");
eq(matchLocalFile("qwen-image-2.1-UC-fp8-fixed.safetensors", local).localMatch, "fuzzy", "near name is fuzzy");
eq(matchLocalFile("other-model.safetensors", local).localMatch, "missing", "unrelated name is missing");
eq(matchLocalFile("other-model.safetensors", undefined).localMatch, "unchecked", "no local list is unchecked");

const listed = assembleListReport(
  [
    "##BEGIN\t/data/comfy/models\t/data/comfy/models",
    "f\t10\t2026-01-01\ta.safetensors\t",
    "##END",
    "##ERR\t/data/comfy/missing\tPath not found.",
    "##BEGIN\t/data/comfy/link\t/etc/passwd",
    "f\t1\t2026-01-01\tsecret\t",
    "##END",
  ].join("\n"),
  roots,
);
assert(listed.content.includes("a.safetensors"), "kept in-root listing");
assert(listed.content.includes("Path not found."), "missing path stays in the report");
assert(listed.content.includes("Allowed roots: /data/comfy"), "missing path names the roots");
assert(!listed.content.includes("secret"), "escaped realpath is dropped");
assert(/outside|blocked/.test(listed.content), "escaped realpath is an error");
assert(!listed.empty, "a kept file is not an empty report");
assert(!listed.truncated, "a complete listing is not truncated");
assert(listed.content.indexOf("# /data/comfy/models") < listed.content.indexOf("a.safetensors"), "header stays above rows");

const cut = assembleListReport(
  [
    "##BEGIN\t/data/comfy/output\t/data/comfy/output",
    "f\t10\t2026-01-01\tQwen21_UC_00081_.png\t",
    "##TRUNC\t1842\t400",
    "##END",
  ].join("\n"),
  roots,
);
assert(cut.truncated, "remote cap sets truncated");
assert(cut.content.includes("showing 1 of 1842"), "truncated note names the total");
assert(cut.content.indexOf("truncated:") < cut.content.indexOf("Qwen21_UC_00081_.png"), "truncated note is above the rows");
assert(cut.content.includes("glob"), "truncated note tells the caller to filter by name");

const command = listCommand(["/data/o'brien"]);
assert(command.includes(`list_dir ${shq("/data/o'brien")}`), "list path is one quoted argument");
assert(command.includes("realpath -e"), "list resolves the path before find");
assert(!command.includes("-name"), "unfiltered list does not add -name");
assert(command.includes("##TRUNC"), "list reports when head cuts the directory");

const named = listCommand(["/data/comfy/output"], "qwen21_restore_00081.png");
assert(named.includes(`-name ${shq("qwen21_restore_00081.png")}`), "filename check is a find -name filter");
assert(isOneShellWord(shq("qwen21_restore_00081.png")), "filename glob is one shell word");
assert(comfyTunnelRefusal("channel 1: open failed: connect failed: Connection refused"), "refused tunnel");
assert(!comfyTunnelRefusal("Warning: Permanently added"), "host key notice is not a refusal");

function isOneShellWord(value: string): boolean {
  if (!value.startsWith("'") || !value.endsWith("'")) return false;
  const body = value.slice(1, -1);
  let index = 0;
  while (index < body.length) {
    if (body[index] !== "'") {
      index += 1;
      continue;
    }
    if (body.slice(index, index + 4) !== `'\\''`) return false;
    index += 4;
  }
  return true;
}

console.log("extension selfcheck ok");
