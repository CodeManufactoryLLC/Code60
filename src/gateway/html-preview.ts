import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { pipeline } from "node:stream/promises";
import type { HtmlPreviews } from "../application/index.js";

const TYPES: Readonly<Record<string, string>> = {
  ".avif": "image/avif",
  ".css": "text/css; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".gif": "image/gif",
  ".htm": "text/html; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

/** The preview a Host header names, as `<id>.localhost` with any port; else undefined. */
export function htmlPreviewId(host: string | undefined): string | undefined {
  return /^([0-9a-f]{32})\.localhost(?::\d{1,5})?$/.exec(host ?? "")?.[1];
}

/** The tree path a request names, decoded; undefined when it is malformed. */
function requestPath(url: string | undefined): string | undefined {
  if (!url?.startsWith("/")) return undefined;
  try {
    const parts = (url.split(/[?#]/, 1)[0] ?? "").slice(1).split("/").map(decodeURIComponent);
    return parts.some((part) => part.includes("/")) ? undefined : parts.join("/");
  } catch {
    return undefined;
  }
}

/**
 * Serves an HTML file of a file tree, and the files beside it, read-only on the preview's own
 * origin. Its scripts run there, apart from Code60: it gets no credentials, only Code60's page
 * may frame it, and no other site can load its files.
 */
export function serveHtmlPreview(
  previews: HtmlPreviews,
  id: string,
  appOrigin: string,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const send = (status: number, type: string, text: string) => {
    response.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(text) });
    response.end(request.method === "HEAD" ? undefined : text);
  };
  const fail = (status: number, text: string) => send(status, "text/plain; charset=utf-8", text);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "same-origin");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("Content-Security-Policy", `frame-ancestors 'self' ${appOrigin}`);
  void (async () => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      return fail(405, "Only reading is allowed.");
    }
    if (!previews.has(id)) return fail(404, "This preview has ended. Open the file again.");
    const path = requestPath(request.url);
    if (path === undefined) return fail(400, "Invalid address.");
    const item = await previews.find(id, path);
    if (!item) return fail(404, "File not found.");
    if (item.kind === "folder") {
      // The page moves itself to the folder's own address, so its relative links resolve. The
      // desktop shell sends HTTP redirects to the system browser, so none is used.
      const name = encodeURIComponent(path.split("/").at(-1) ?? "");
      return send(
        200,
        "text/html; charset=utf-8",
        `<!doctype html><meta http-equiv="refresh" content="0;url=./${name}/">`,
      );
    }
    const { file, size } = await previews.read(item.path);
    try {
      response.writeHead(200, {
        "Content-Type": TYPES[extname(item.path).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": size,
      });
      if (request.method === "HEAD" || size === 0) response.end();
      // Only the promised length: a file that grows while it is read must not overrun it.
      else await pipeline(file.createReadStream({ end: size - 1, autoClose: false }), response);
    } finally {
      await file.close();
    }
  })().catch(() => {
    if (response.headersSent) response.destroy();
    else fail(500, "Could not read this file.");
  });
}
