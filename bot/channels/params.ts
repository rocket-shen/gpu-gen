import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { rememberStateRoot, resolveStateRoot } from "../lib/agent-state";
import { listLoaderChoices, listSamplerChoices } from "../lib/comfy-client";
import { ensureComfyTunnel } from "../lib/comfy-tunnel";
import {
  MAX_BATCH,
  MAX_SIDE,
  MAX_STEPS,
  MIN_SIDE,
  pixelCapMessage,
} from "../lib/generation-limits";
import {
  loadParamDraft,
  loadParamJob,
  paramsBaseFromRequest,
  saveParamJob,
  type ParamDraft,
  type ParamJob,
} from "../lib/param-draft";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";

const idQuery = z.object({
  id: z.string().min(1).max(80),
});

const confirmBody = z.object({
  id: z.string().min(1).max(80),
  workflow: z.enum(["qwen21_uc_t2i", "qwen21_ausboss_gen_edit"]),
  prompt: z.string().min(1),
  negative_prompt: z.string(),
  model: z.string().min(1),
  text_encoder: z.string().min(1),
  vae: z.string().min(1),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  steps: z.number().int().min(1).max(MAX_STEPS),
  cfg: z.number().positive(),
  sampler: z.string().min(1).max(64),
  scheduler: z.string().min(1).max(64),
  seed: z.number().int().nonnegative().nullable(),
  text_encoder_resolution: z.number().int().positive(),
  lora: z.string(),
  lora_strength: z.number(),
  count: z.number().int().min(1).max(MAX_BATCH),
  mode: z.enum(["generate", "edit"]).optional(),
  image: z.string().max(1024).optional(),
});

type FormOptions = {
  models: string[];
  text_encoders: string[];
  vaes: string[];
  loras: string[];
  samplers: string[];
  schedulers: string[];
  error: string | null;
};

export default defineChannel({
  routes: [
    GET("/", {
      description: "Show the generation parameter form",
      querySchema: idQuery,
      handler: async (request, { query, host }) => {
        try {
          const draft = await loadParamDraft(host.kv, query.id);
          if (!draft) return html(renderError("这张参数表不存在或已过期。"), 404);
          const options = await loadOptions(draft);
          return html(renderForm(draft, options, paramsBaseFromRequest(request)));
        } catch (error) {
          return html(renderError(error), 502);
        }
      },
    }),
    GET("/status", {
      description: "Read generation status for a parameter form",
      querySchema: idQuery,
      handler: async (_request, { query, host }) => {
        const draft = await loadParamDraft(host.kv, query.id);
        if (!draft) return Response.json({ status: "error", message: "这张参数表不存在或已过期。" }, { status: 404 });
        const job = await loadParamJob(host.kv, query.id);
        return Response.json(job ?? { status: "idle", message: "", galleryUrl: null, images: [] });
      },
    }),
    POST("/confirm", {
      description: "Confirm the parameter form and generate",
      bodySchema: confirmBody,
      handler: async (_request, { body, host, callTool, waitUntil }) => {
        try {
          const draft = await loadParamDraft(host.kv, body.id);
          if (!draft) return Response.json({ status: "error", message: "这张参数表不存在或已过期。" }, { status: 404 });
          const current = await loadParamJob(host.kv, body.id);
          if (current?.status === "running") {
            return Response.json(current);
          }
          const input = confirmInput(draft, body);
          await saveParamJob(host.kv, body.id, {
            status: "running",
            message: "正在生成。",
            galleryUrl: null,
            images: [],
          });
          waitUntil(runConfirmed(host.kv, body.id, input, callTool));
          return Response.json({ status: "running", message: "正在生成。", galleryUrl: null, images: [] });
        } catch (error) {
          return Response.json({ status: "error", message: errorMessage(error), galleryUrl: null, images: [] }, { status: 400 });
        }
      },
    }),
  ],
});

async function runConfirmed(
  kv: Parameters<typeof saveParamJob>[0],
  id: string,
  input: Record<string, unknown>,
  callTool: (name: string, input?: unknown) => Promise<{ isError: boolean; result: unknown; errorMessage?: string }>,
): Promise<void> {
  try {
    const outcome = await callTool("comfy_run", input);
    const result = asRecord(outcome.result);
    if (outcome.isError || result.status !== "ok") {
      await saveParamJob(kv, id, {
        status: "error",
        message: outcome.errorMessage || stringField(result.message) || "生成失败。",
        galleryUrl: null,
        images: [],
      });
      return;
    }
    const images = Array.isArray(result.images)
      ? result.images.flatMap((item) => {
          const row = asRecord(item);
          const viewUrl = stringField(row.viewUrl);
          const filename = stringField(row.filename);
          return viewUrl ? [{ filename: filename || viewUrl, viewUrl }] : [];
        })
      : [];
    await saveParamJob(kv, id, {
      status: "ok",
      message: "生成完成。",
      galleryUrl: stringField(result.galleryUrl) || null,
      images,
    });
  } catch (error) {
    await saveParamJob(kv, id, {
      status: "error",
      message: errorMessage(error),
      galleryUrl: null,
      images: [],
    });
  }
}

function confirmInput(draft: ParamDraft, body: z.infer<typeof confirmBody>): Record<string, unknown> {
  if (body.workflow === "qwen21_uc_t2i") {
    assertSize(body.width, body.height);
  } else if (body.mode === "edit") {
    if (!body.image?.trim()) throw new Error("改图需要 image。");
  } else {
    assertSize(body.width, body.height);
  }
  const input: Record<string, unknown> = {
    prompt: body.prompt,
    workflow: body.workflow,
    negative_prompt: body.negative_prompt,
    steps: body.steps,
    model: body.model,
    text_encoder: body.text_encoder,
    vae: body.vae,
    count: body.count,
    confirmed: true,
  };
  if (body.seed !== null) input.seed = body.seed;
  if (body.workflow === "qwen21_uc_t2i") {
    input.width = body.width;
    input.height = body.height;
    input.cfg = body.cfg;
    input.sampler = body.sampler;
    input.scheduler = body.scheduler;
    input.text_encoder_resolution = body.text_encoder_resolution;
  } else {
    input.mode = body.mode ?? "generate";
    if (body.mode === "edit") input.image = body.image;
    else {
      input.width = body.width;
      input.height = body.height;
    }
  }
  if (!body.lora) {
    if (draft.loras.length > 0) input.disable_lora = true;
  } else if (body.lora === draft.lora && draft.loras.length > 1 && body.lora_strength === draft.lora_strength) {
    input.loras = draft.loras.map((lora) => ({
      name: lora.name,
      strength: lora.strength,
      strength_clip: lora.strength_clip,
    }));
  } else {
    input.lora = body.lora;
    input.lora_strength = body.lora_strength;
  }
  return input;
}

function assertSize(width: number | undefined, height: number | undefined): void {
  if (width === undefined || height === undefined) throw new Error("需要宽和高。");
  if (width < MIN_SIDE || height < MIN_SIDE || width > MAX_SIDE || height > MAX_SIDE || width % 8 || height % 8) {
    throw new Error("宽和高须为 8 的倍数，并且在允许范围内。");
  }
  const message = pixelCapMessage(width, height);
  if (message) throw new Error(message);
}

async function loadOptions(draft: ParamDraft): Promise<FormOptions> {
  const empty: FormOptions = {
    models: withCurrent([], draft.model),
    text_encoders: withCurrent([], draft.text_encoder),
    vaes: withCurrent([], draft.vae),
    loras: withCurrent([], draft.lora),
    samplers: withCurrent([], draft.sampler),
    schedulers: withCurrent([], draft.scheduler),
    error: null,
  };
  try {
    const stateRoot = resolveStateRoot();
    rememberStateRoot(stateRoot);
    const env = loadSshEnv(stateRoot);
    const tunnel = await ensureComfyTunnel(env);
    const [loaders, samplers] = await Promise.all([
      listLoaderChoices(tunnel.localBaseUrl),
      listSamplerChoices(tunnel.localBaseUrl),
    ]);
    return {
      models: withCurrent(loaders.models, draft.model),
      text_encoders: withCurrent(loaders.text_encoders, draft.text_encoder),
      vaes: withCurrent(loaders.vaes, draft.vae),
      loras: withCurrent(loaders.loras, draft.lora),
      samplers: withCurrent(samplers.samplers, draft.sampler),
      schedulers: withCurrent(samplers.schedulers, draft.scheduler),
      error: null,
    };
  } catch (error) {
    return { ...empty, error: errorMessage(error) };
  }
}

function renderForm(draft: ParamDraft, options: FormOptions, base: string): string {
  const ausboss = draft.workflow === "qwen21_ausboss_gen_edit";
  const edit = draft.mode === "edit";
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>生成参数</title>
<style>
body{font-family:sans-serif;margin:24px;background:#111;color:#eee;max-width:760px}
label{display:block;margin:14px 0 6px}
select,textarea,input[type=number]{width:100%;box-sizing:border-box;background:#1c1c1c;color:#eee;border:1px solid #444;padding:8px}
textarea{min-height:90px}
.row{display:grid;grid-template-columns:1fr 72px;gap:12px;align-items:center}
.hint{color:#aaa;font-size:13px}
button{margin-top:18px;padding:10px 16px}
a{color:#9cf}
#result a{display:block;margin:6px 0}
</style></head>
<body>
<h1>生成参数</h1>
<p class="hint">下拉菜单选择模型和工作流，滑条调整数值。确认后开始生成。</p>
${options.error ? `<p>${escapeHtml(options.error)}</p>` : ""}
<form id="form">
  <label>工作流</label>
  <select name="workflow" id="workflow">
    ${option("qwen21_uc_t2i", "qwen21_uc_t2i", draft.workflow)}
    ${option("qwen21_ausboss_gen_edit", "qwen21_ausboss_gen_edit", draft.workflow)}
  </select>
  <div id="mode-fields">
    <label>模式</label>
    <select name="mode" id="mode">
      ${option("generate", "文生", draft.mode ?? "generate")}
      ${option("edit", "改图", draft.mode ?? "generate")}
    </select>
  </div>
  <label>模型</label>
  <select name="model">${options.models.map((name) => option(name, name, draft.model)).join("")}</select>
  <label>文本编码器</label>
  <select name="text_encoder">${options.text_encoders.map((name) => option(name, name, draft.text_encoder)).join("")}</select>
  <label>VAE</label>
  <select name="vae">${options.vaes.map((name) => option(name, name, draft.vae)).join("")}</select>
  <label>LoRA</label>
  <select name="lora" id="lora">
    ${option("", "无", draft.lora)}
    ${options.loras.map((name) => option(name, name, draft.lora)).join("")}
  </select>
  ${slider("lora_strength", "LoRA 强度", draft.lora_strength, 0, 2, 0.05)}
  <div id="size-fields">
    ${slider("width", "宽", draft.width ?? 1024, MIN_SIDE, MAX_SIDE, 8)}
    ${slider("height", "高", draft.height ?? 1024, MIN_SIDE, MAX_SIDE, 8)}
  </div>
  ${slider("steps", "步数", draft.steps, 1, MAX_STEPS, 1)}
  <div id="uc-fields">
    ${slider("cfg", "CFG", draft.cfg, 0.1, 10, 0.1)}
    <label>采样器</label>
    <select name="sampler">${options.samplers.map((name) => option(name, name, draft.sampler)).join("")}</select>
    <label>调度器</label>
    <select name="scheduler">${options.schedulers.map((name) => option(name, name, draft.scheduler)).join("")}</select>
    ${slider("text_encoder_resolution", "文本编码分辨率", draft.text_encoder_resolution, 256, 2048, 64)}
  </div>
  ${slider("count", "张数", draft.count, 1, MAX_BATCH, 1)}
  <label>种子</label>
  <label><input type="checkbox" id="seed-random" ${draft.seed === null ? "checked" : ""}> 随机</label>
  <input type="number" id="seed" min="0" step="1" value="${draft.seed ?? ""}" ${draft.seed === null ? "disabled" : ""}>
  <label>改图图片</label>
  <input type="text" id="image" value="${escapeHtml(draft.image ?? "")}" placeholder="文件名.png [input]">
  <label>正向提示词</label>
  <textarea name="prompt">${escapeHtml(draft.prompt)}</textarea>
  <label>负向提示词</label>
  <textarea name="negative_prompt">${escapeHtml(draft.negative_prompt)}</textarea>
  <button type="submit">确认生成</button>
</form>
<div id="result"></div>
<script>
const draftId = ${JSON.stringify(draft.id)};
const statusUrl = ${JSON.stringify(`${base}/status?id=${encodeURIComponent(draft.id)}`)};
const confirmUrl = ${JSON.stringify(`${base}/confirm`)};
const workflow = document.getElementById("workflow");
const mode = document.getElementById("mode");
const seedRandom = document.getElementById("seed-random");
const seed = document.getElementById("seed");
function syncFields() {
  const ausboss = workflow.value === "qwen21_ausboss_gen_edit";
  const edit = ausboss && mode.value === "edit";
  document.getElementById("uc-fields").style.display = ausboss ? "none" : "block";
  document.getElementById("size-fields").style.display = edit ? "none" : "block";
  document.getElementById("image").style.display = edit ? "block" : "none";
  document.getElementById("mode-fields").style.display = ausboss ? "block" : "none";
}
function syncSeed() { seed.disabled = seedRandom.checked; }
workflow.addEventListener("change", syncFields);
mode.addEventListener("change", syncFields);
seedRandom.addEventListener("change", syncSeed);
document.querySelectorAll("input[type=range]").forEach((input) => {
  const output = document.getElementById(input.name + "-value");
  const paint = () => { if (output) output.textContent = input.value; };
  input.addEventListener("input", paint);
  paint();
});
syncFields();
syncSeed();
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const body = {
    id: draftId,
    workflow: form.workflow.value,
    prompt: form.prompt.value,
    negative_prompt: form.negative_prompt.value,
    model: form.model.value,
    text_encoder: form.text_encoder.value,
    vae: form.vae.value,
    width: Number(form.width.value),
    height: Number(form.height.value),
    steps: Number(form.steps.value),
    cfg: Number(form.cfg.value),
    sampler: form.sampler.value,
    scheduler: form.scheduler.value,
    seed: seedRandom.checked ? null : Number(seed.value),
    text_encoder_resolution: Number(form.text_encoder_resolution.value),
    lora: form.lora.value,
    lora_strength: Number(form.lora_strength.value),
    count: Number(form.count.value),
    mode: form.mode.value,
    image: document.getElementById("image").value,
  };
  const result = document.getElementById("result");
  result.textContent = "正在提交。";
  const response = await fetch(confirmUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const started = await response.json();
  if (!response.ok) {
    result.textContent = started.message || "提交失败。";
    return;
  }
  poll();
});
async function poll() {
  const result = document.getElementById("result");
  const response = await fetch(statusUrl);
  const job = await response.json();
  if (job.status === "running" || job.status === "idle") {
    result.textContent = job.message || "正在生成。";
    setTimeout(poll, 2000);
    return;
  }
  if (job.status !== "ok") {
    result.textContent = job.message || "生成失败。";
    return;
  }
  const links = [];
  if (job.galleryUrl) links.push('<a href="' + job.galleryUrl + '">' + job.galleryUrl + '</a>');
  for (const image of job.images || []) links.push('<a href="' + image.viewUrl + '">' + image.viewUrl + '</a>');
  result.innerHTML = links.join("");
}
</script>
</body></html>`;
}

function slider(name: string, label: string, value: number, min: number, max: number, step: number): string {
  return `<label>${escapeHtml(label)} <span id="${name}-value">${value}</span></label>
  <div class="row"><input type="range" name="${name}" min="${min}" max="${max}" step="${step}" value="${value}"><span>${min}–${max}</span></div>`;
}

function option(value: string, label: string, selected: string): string {
  return `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`;
}

function withCurrent(names: string[], current: string): string[] {
  if (!current || names.includes(current)) return names;
  return [current, ...names];
}

function renderError(error: unknown): string {
  return `<!doctype html><html lang="zh-CN"><body><p>${escapeHtml(errorMessage(error))}</p></body></html>`;
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function errorMessage(error: unknown): string {
  const raw = typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
  let secret = "";
  try {
    secret = loadSshEnv(resolveStateRoot()).password;
  } catch {
    secret = "";
  }
  return redactSecrets(raw, [secret]);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}
