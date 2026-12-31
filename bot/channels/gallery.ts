import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { rememberStateRoot, resolveStateRoot } from "../lib/agent-state";
import {
  deleteOutputImage,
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
      description: "Delete one output image after the gallery form asks",
      bodySchema: z.object({
        filename: z.string().min(1).max(240),
        subfolder: z.string().max(240).optional(),
      }),
      handler: async (_request, { body }) => {
        try {
          const env = loadEnv();
          await deleteOutputImage(env, body.filename, body.subfolder ?? "");
          return Response.json({ status: "ok", filename: body.filename });
        } catch (error) {
          return html(renderError(error), 502);
        }
      },
    }),
  ],
});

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
  <button type="button" class="thumb" data-index="${index}" data-view="${escapeHtml(links.viewUrl)}" data-label="${label}">
    <img src="${escapeHtml(links.viewUrl)}" alt="${label}" loading="lazy" decoding="async">
  </button>
  <figcaption>${label}</figcaption>
  <p><a href="${escapeHtml(links.downloadUrl)}">下载</a></p>
  <button type="button" data-filename="${escapeHtml(image.filename)}" data-subfolder="${escapeHtml(image.subfolder)}" onclick="removeImage(this)">删除</button>
</figure>`;
    })
    .join("\n");
  const note = truncated ? "<p>只显示最近的一部分图片。</p>" : "";
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>ComfyUI output</title>
<style>
body{font-family:sans-serif;margin:24px;background:#111;color:#eee}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
figure img{width:100%;height:180px;object-fit:contain;background:#000}
figure{margin:0;padding:8px;background:#1c1c1c}
.thumb{display:block;width:100%;padding:0;border:0;background:transparent;cursor:pointer}
a{color:#9cf} figure button{margin-top:4px}
#lightbox{position:fixed;inset:0;background:rgba(0,0,0,.92);display:none;align-items:center;justify-content:center;z-index:10}
#lightbox.open{display:flex}
#lightbox img{max-width:86vw;max-height:92vh;object-fit:contain}
#lightbox .side{position:absolute;top:0;bottom:0;width:28%;border:0;background:transparent;color:#fff;font-size:48px;cursor:pointer}
#lightbox .side.prev{left:0}
#lightbox .side.next{right:0}
#lightbox .caption{position:absolute;left:0;right:0;bottom:12px;text-align:center;color:#ddd;pointer-events:none}
</style></head>
<body>
<h1>GPU 上的 output</h1>
<p>${escapeHtml("/root/autodl-tmp/ComfyUI/output")}，共 ${images.length} 张。</p>
${note}
<main>${cards || "<p>这个文件夹里还没有图片。</p>"}</main>
<div id="lightbox" hidden>
  <button type="button" class="side prev" aria-label="上一张" onclick="stepImage(-1)">‹</button>
  <img id="lightbox-img" alt="">
  <button type="button" class="side next" aria-label="下一张" onclick="stepImage(1)">›</button>
  <p class="caption" id="lightbox-caption"></p>
</div>
<script>
const thumbs = Array.from(document.querySelectorAll(".thumb"));
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const lightboxCaption = document.getElementById("lightbox-caption");
let currentIndex = 0;
thumbs.forEach((thumb) => {
  thumb.addEventListener("click", () => openImage(Number(thumb.getAttribute("data-index") || "0")));
});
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
  if (!lightbox.classList.contains("open")) return;
  if (event.key === "Escape") closeImage();
  if (event.key === "ArrowLeft") stepImage(-1);
  if (event.key === "ArrowRight") stepImage(1);
});
async function removeImage(button) {
  const filename = button.getAttribute("data-filename") || "";
  const subfolder = button.getAttribute("data-subfolder") || "";
  if (!confirm("删除 " + filename + "？")) return;
  const response = await fetch(${JSON.stringify(`${base}/delete`)}, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename, subfolder }),
  });
  if (!response.ok) {
    alert(await response.text());
    return;
  }
  location.reload();
}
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
