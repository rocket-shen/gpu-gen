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
    .map((image) => {
      const links = outputLinks(image, base);
      const label = escapeHtml(image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename);
      return `<figure>
  <a href="${escapeHtml(links.viewUrl)}"><img src="${escapeHtml(links.viewUrl)}" alt="${label}"></a>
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
img{width:100%;height:180px;object-fit:contain;background:#000}
figure{margin:0;padding:8px;background:#1c1c1c}
a{color:#9cf} button{margin-top:4px}
</style></head>
<body>
<h1>GPU 上的 output</h1>
<p>${escapeHtml("/root/autodl-tmp/ComfyUI/output")}，共 ${images.length} 张。</p>
${note}
<main>${cards || "<p>这个文件夹里还没有图片。</p>"}</main>
<script>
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
