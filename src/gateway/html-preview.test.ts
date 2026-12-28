import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HtmlPreviews } from "../application/index.js";
import { htmlPreviewId, serveHtmlPreview } from "./html-preview.js";

const APP = "http://127.0.0.1:6060";
let root: string;
let server: Server;
let id: string;
let previews: HtmlPreviews;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "code60-html-preview-")));
  await mkdir(join(root, "my site", "assets"), { recursive: true });
  await writeFile(join(root, "my site", "index.html"), "<p>é</p>");
  await writeFile(join(root, "my site", "assets", "app.js"), "export {};");
  await writeFile(join(root, "my site", "empty.css"), "");
  await writeFile(join(root, "my site", "data.bin"), Buffer.from([0, 1, 2]));
  previews = new HtmlPreviews();
  ({ id } = await previews.open(root, "my site/index.html"));
  server = createServer((request, response) =>
    serveHtmlPreview(previews, id, APP, request, response),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterEach(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await rm(root, { recursive: true, force: true });
});

async function get(path: string, method = "GET") {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const request = httpRequest({ host: "127.0.0.1", port: address.port, path, method });
  request.end();
  const [response] = await once(request, "response");
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  return {
    status: response.statusCode as number,
    headers: response.headers as Record<string, string>,
    body: Buffer.concat(chunks).toString(),
  };
}

describe("htmlPreviewId", () => {
  it("accepts only an exact preview host", () => {
    const name = "0123456789abcdef".repeat(2);
    expect(htmlPreviewId(`${name}.localhost:6060`)).toBe(name);
    expect(htmlPreviewId(`${name}.localhost`)).toBe(name);
    for (const host of [
      undefined,
      "127.0.0.1:6060",
      "3000.localhost:6060",
      `${name}.localhost.example.com`,
      `x.${name}.localhost`,
      `${name.toUpperCase()}.localhost`,
    ])
      expect(htmlPreviewId(host)).toBeUndefined();
  });
});

describe("serveHtmlPreview", () => {
  it("serves the page and its files, which only Code60 may frame and no site may load", async () => {
    const page = await get("/my%20site/index.html?x=1");
    expect(page).toMatchObject({ status: 200, body: "<p>é</p>" });
    expect(page.headers).toMatchObject({
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `frame-ancestors 'self' ${APP}`,
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    });
    expect((await get("/assets/app.js")).headers["content-type"]).toContain("text/javascript");
    expect(await get("/my%20site/empty.css")).toMatchObject({ status: 200, body: "" });
    expect((await get("/my%20site/data.bin")).headers["content-type"]).toBe(
      "application/octet-stream",
    );
    expect(await get("/my%20site/index.html", "HEAD")).toMatchObject({ status: 200, body: "" });
  });

  it("moves a folder's page to its own address without an HTTP redirect", async () => {
    const folder = await get("/my%20site");
    expect(folder.status).toBe(200);
    expect(folder.body).toContain('content="0;url=./my%20site/"');
    expect((await get("/my%20site/")).body).toBe("<p>é</p>");
  });

  it("refuses other methods, bad addresses, missing files and ended previews", async () => {
    expect((await get("/", "POST")).status).toBe(405);
    expect((await get("/%zz")).status).toBe(400);
    expect((await get("/..%2f..%2fetc/passwd")).status).toBe(400);
    expect((await get("/nope.js")).status).toBe(404);
    id = "0".repeat(32);
    expect(await get("/my%20site/index.html")).toMatchObject({
      status: 404,
      body: "This preview has ended. Open the file again.",
    });
  });

  it("reports a file it cannot read", async () => {
    vi.spyOn(previews, "read").mockRejectedValue(new Error("EACCES /private/path"));
    expect(await get("/my%20site/index.html")).toMatchObject({
      status: 500,
      body: "Could not read this file.",
    });
  });
});
