import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { rememberStateRoot, resolveStateRoot } from "../lib/agent-state";
import {
  deleteOutputImages,
  galleryBaseFromRequest,
  listOutputImages,
  outputLinks,
  readOutputImage,
} from "../lib/comfy-output";
import { loadSshEnv, redactSecrets } from "../lib/ssh-env";

const imageQuery = z.object({
  filename: z.string().min(1).max(240),
  subfolder: z.string().max(240).optional(),
});

const imageRef = z.object({
  filename: z.string().min(1).max(240),
  subfolder: z.string().max(240).optional(),
});

export default defineChannel({
  routes: [
    GET("/", {
      description: "Browse images in the GPU ComfyUI output folder",
      querySchema: z.object({}),
      handler: async (request) => {
        try {
          const env = loadEnv();
          const listed = await listOutputImages(env);
          return html(renderGallery(listed.images, listed.truncated, galleryBaseFromRequest(request)));
        } catch (error) {
          return html(renderError(error), 502);
        }
      },
    }),
    GET("/view", {
      description: "Show one output image",
      querySchema: imageQuery,
      handler: async (_request, { query }) => imageResponse(query.filename, query.subfolder ?? "", false),
    }),
    GET("/download", {
      description: "Download one output image",
      querySchema: imageQuery,
      handler: async (_request, { query }) => imageResponse(query.filename, query.subfolder ?? "", true),
    }),
    POST("/delete", {
      description: "Delete selected output images after the gallery dialog confirms",
      bodySchema: z.object({
        filename: z.string().min(1).max(240).optional(),
        subfolder: z.string().max(240).optional(),
        images: z.array(imageRef).min(1).max(200).optional(),
      }),
      handler: async (_request, { body }) => {
        try {
          const images = selectedImages(body);
          if (images.length === 0) {
            return Response.json({ status: "error", message: "No images selected." }, { status: 400 });
          }
          const env = loadEnv();
          await deleteOutputImages(env, images);
          return Response.json({ status: "ok", deleted: images.map((image) => image.filename) });
        } catch (error) {
          return html(renderError(error), 502);
        }
      },
    }),
  ],
});

function selectedImages(body: {
  filename?: string;
  subfolder?: string;
  images?: Array<{ filename: string; subfolder?: string }>;
}): Array<{ filename: string; subfolder: string }> {
  if (body.images && body.images.length > 0) {
    return body.images.map((image) => ({ filename: image.filename, subfolder: image.subfolder ?? "" }));
  }
  if (body.filename) return [{ filename: body.filename, subfolder: body.subfolder ?? "" }];
  return [];
}

function loadEnv() {
  const stateRoot = resolveStateRoot();
  rememberStateRoot(stateRoot);
  return loadSshEnv(stateRoot);
}

async function imageResponse(filename: string, subfolder: string, download: boolean): Promise<Response> {
  try {
    const env = loadEnv();
    const image = await readOutputImage(env, filename, subfolder);
    const disposition = download ? "attachment" : "inline";
    return new Response(new Uint8Array(image.bytes), {
      headers: {
        "content-type": image.contentType,
        "content-disposition": `${disposition}; filename="${image.filename.replace(/"/g, "")}"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    return html(renderError(error), 502);
  }
}

function renderGallery(
  images: Array<{ filename: string; subfolder: string; bytes: number }>,
  truncated: boolean,
  base: string,
): string {
  const cards = images
    .map((image, index) => {
      const links = outputLinks(image, base);
      const label = escapeHtml(image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename);
      return `<figure>
  <label class="pick"><input type="checkbox" class="select" data-filename="${escapeHtml(image.filename)}" data-subfolder="${escapeHtml(image.subfolder)}" data-label="${label}"> 选择</label>
  <button type="button" class="thumb" data-index="${index}" data-view="${escapeHtml(links.viewUrl)}" data-label="${label}">
    <img src="${escapeHtml(links.viewUrl)}" alt="${label}" loading="lazy" decoding="async">
  </button>
  <figcaption>${label}</figcaption>
  <p><a href="${escapeHtml(links.downloadUrl)}">下载</a></p>
</figure>`;
    })
    .join("\n");
  const note = truncated ? "<p>只显示最近的一部分图片。</p>" : "";
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>ComfyUI output</title>
<style>
body{font-family:sans-serif;margin:24px;background:#111;color:#eee}
.bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:0 0 16px}
.bar button{padding:6px 12px;cursor:pointer}
.bar button:disabled{opacity:.45;cursor:default}
main{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}
figure img{width:100%;height:140px;object-fit:contain;background:#000}
figure{margin:0;padding:8px;background:#1c1c1c;position:relative}
figure.picked{outline:2px solid #3dbe6a}
.pick{display:flex;gap:6px;align-items:center;margin-bottom:6px;font-size:13px;cursor:pointer}
.thumb{display:block;width:100%;padding:0;border:0;background:transparent;cursor:pointer}
a{color:#9cf}
#lightbox{position:fixed;inset:0;background:rgba(0,0,0,.92);display:none;align-items:center;justify-content:center;z-index:10}
#lightbox.open{display:flex}
#lightbox img{max-width:86vw;max-height:92vh;object-fit:contain}
#lightbox .side{position:absolute;top:0;bottom:0;width:28%;border:0;background:transparent;color:#fff;font-size:48px;cursor:pointer}
#lightbox .side.prev{left:0}
#lightbox .side.next{right:0}
#lightbox .caption{position:absolute;left:0;right:0;bottom:12px;text-align:center;color:#ddd;pointer-events:none}
#confirm{position:fixed;inset:0;background:rgba(0,0,0,.62);display:none;align-items:center;justify-content:center;z-index:20}
#confirm.open{display:flex}
#confirm .dialog{width:min(480px,92vw);background:#1c1c1c;border:1px solid #444;padding:16px 18px}
#confirm h2{margin:0 0 8px;font-size:18px}
#confirm ul{max-height:220px;overflow:auto;padding-left:18px}
#confirm .actions{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
#confirm button{padding:6px 12px;cursor:pointer}
</style></head>
<body>
<h1>GPU 上的 output</h1>
<p>${escapeHtml("/root/autodl-tmp/ComfyUI/output")}，共 ${images.length} 张。</p>
${note}
<div class="bar">
  <label><input type="checkbox" id="select-all"> 全选</label>
  <span id="selected-count">已选 0 张</span>
  <button type="button" id="delete-selected" disabled>删除所选</button>
</div>
<main>${cards || "<p>这个文件夹里还没有图片。</p>"}</main>
<div id="lightbox" hidden>
  <button type="button" class="side prev" aria-label="上一张" onclick="stepImage(-1)">‹</button>
  <img id="lightbox-img" alt="">
  <button type="button" class="side next" aria-label="下一张" onclick="stepImage(1)">›</button>
  <p class="caption" id="lightbox-caption"></p>
</div>
<div id="confirm" hidden>
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
    <h2 id="confirm-title">确认删除</h2>
    <p id="confirm-text"></p>
    <ul id="confirm-list"></ul>
    <div class="actions">
      <button type="button" id="confirm-cancel">取消</button>
      <button type="button" id="confirm-ok">确认删除</button>
    </div>
  </div>
</div>
<script>
const thumbs = Array.from(document.querySelectorAll(".thumb"));
const selects = Array.from(document.querySelectorAll(".select"));
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const lightboxCaption = document.getElementById("lightbox-caption");
const confirmBox = document.getElementById("confirm");
const confirmText = document.getElementById("confirm-text");
const confirmList = document.getElementById("confirm-list");
const selectedCount = document.getElementById("selected-count");
const deleteSelected = document.getElementById("delete-selected");
const selectAll = document.getElementById("select-all");
let currentIndex = 0;
thumbs.forEach((thumb) => {
  thumb.addEventListener("click", () => openImage(Number(thumb.getAttribute("data-index") || "0")));
});
selects.forEach((box) => {
  box.addEventListener("change", syncSelection);
  box.addEventListener("click", (event) => event.stopPropagation());
});
selectAll.addEventListener("change", () => {
  selects.forEach((box) => { box.checked = selectAll.checked; });
  syncSelection();
});
deleteSelected.addEventListener("click", openConfirm);
document.getElementById("confirm-cancel").addEventListener("click", closeConfirm);
document.getElementById("confirm-ok").addEventListener("click", deleteConfirmed);
confirmBox.addEventListener("click", (event) => {
  if (event.target === confirmBox) closeConfirm();
});
function selectedBoxes() {
  return selects.filter((box) => box.checked);
}
function syncSelection() {
  const chosen = selectedBoxes();
  selectedCount.textContent = "已选 " + chosen.length + " 张";
  deleteSelected.disabled = chosen.length === 0;
  selectAll.checked = selects.length > 0 && chosen.length === selects.length;
  selectAll.indeterminate = chosen.length > 0 && chosen.length < selects.length;
  selects.forEach((box) => {
    const figure = box.closest("figure");
    if (figure) figure.classList.toggle("picked", box.checked);
  });
}
function openConfirm() {
  const chosen = selectedBoxes();
  if (!chosen.length) return;
  confirmText.textContent = "将删除这 " + chosen.length + " 张图片，删除后不能恢复。";
  confirmList.replaceChildren(...chosen.map((box) => {
    const item = document.createElement("li");
    item.textContent = box.getAttribute("data-label") || box.getAttribute("data-filename") || "";
    return item;
  }));
  confirmBox.hidden = false;
  confirmBox.classList.add("open");
}
function closeConfirm() {
  confirmBox.classList.remove("open");
  confirmBox.hidden = true;
}
async function deleteConfirmed() {
  const chosen = selectedBoxes();
  if (!chosen.length) {
    closeConfirm();
    return;
  }
  const ok = document.getElementById("confirm-ok");
  ok.disabled = true;
  const response = await fetch(${JSON.stringify(`${base}/delete`)}, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      images: chosen.map((box) => ({
        filename: box.getAttribute("data-filename") || "",
        subfolder: box.getAttribute("data-subfolder") || "",
      })),
    }),
  });
  ok.disabled = false;
  if (!response.ok) {
    alert(await response.text());
    return;
  }
  location.reload();
}
function openImage(index) {
  if (!thumbs.length) return;
  currentIndex = (index + thumbs.length) % thumbs.length;
  const thumb = thumbs[currentIndex];
  lightboxImg.src = thumb.getAttribute("data-view") || "";
  lightboxImg.alt = thumb.getAttribute("data-label") || "";
  lightboxCaption.textContent = thumb.getAttribute("data-label") || "";
  lightbox.hidden = false;
  lightbox.classList.add("open");
}
function closeImage() {
  lightbox.classList.remove("open");
  lightbox.hidden = true;
  lightboxImg.removeAttribute("src");
}
function stepImage(delta) {
  openImage(currentIndex + delta);
}
lightbox.addEventListener("click", (event) => {
  if (event.target === lightbox) closeImage();
});
document.addEventListener("keydown", (event) => {
  if (confirmBox.classList.contains("open")) {
    if (event.key === "Escape") closeConfirm();
    return;
  }
  if (!lightbox.classList.contains("open")) return;
  if (event.key === "Escape") closeImage();
  if (event.key === "ArrowLeft") stepImage(-1);
  if (event.key === "ArrowRight") stepImage(1);
});
syncSelection();
</script>
</body></html>`;
}

function renderError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  let secret = "";
  try {
    secret = loadEnv().password;
  } catch {
    secret = "";
  }
  return `<!doctype html><html lang="zh-CN"><body><p>${escapeHtml(redactSecrets(raw, [secret]))}</p></body></html>`;
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
