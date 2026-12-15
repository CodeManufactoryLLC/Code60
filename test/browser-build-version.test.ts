import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  connectBrowser,
  connectionPolicy,
  otherBuild,
  resumableSession,
  saveBrowserSession,
} from "../src/renderer/browser-client.js";
import { PAGE_VERSION } from "../src/renderer/page-version.js";

// A page and its backend compare Code60 versions instead of a protocol number (VER-3.1.1).
afterEach(() => {
  vi.unstubAllGlobals();
});

function storage() {
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
}

function backend(response: unknown) {
  const requests: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit) => {
      requests.push({ path, body: options.body ? JSON.parse(String(options.body)) : undefined });
      return new Response(JSON.stringify(response), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return requests;
}

it("takes its version from package.json at build time", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(PAGE_VERSION).toBe(manifest.version);
});

it("names both versions and says to reload when the backend runs another build", () => {
  expect(otherBuild(PAGE_VERSION)).toBeUndefined();
  expect(otherBuild("0.0.1")).toBe(
    `This page is from Code60 ${PAGE_VERSION}, but the backend runs Code60 0.0.1. Reload the page.`,
  );
  expect(otherBuild(1)).toBe(
    `This page is from Code60 ${PAGE_VERSION}, but the backend runs an earlier Code60 version. Reload the page.`,
  );
});

it("refuses the connection policy of a backend from another build", async () => {
  backend({ version: PAGE_VERSION, requirePairing: true });
  expect(await connectionPolicy()).toEqual({ version: PAGE_VERSION, requirePairing: true });
  backend({ version: "0.0.1", requirePairing: false });
  await expect(connectionPolicy()).rejects.toThrow(
    "but the backend runs Code60 0.0.1. Reload the page.",
  );
});

it("sends the page's version when it connects", async () => {
  const requests = backend({ token: "t", generation: 1, controlling: true, version: PAGE_VERSION });
  await connectBrowser();
  expect(requests).toEqual([{ path: "/api/connect", body: { version: PAGE_VERSION } }]);
});

it("resumes only a saved session that this build's backend issued", () => {
  storage();
  expect(resumableSession()).toBeNull();
  const session = { token: "t", generation: 1, controlling: true, version: PAGE_VERSION };
  saveBrowserSession(session);
  expect(resumableSession()).toEqual(session);
  saveBrowserSession({ ...session, version: "0.0.1" });
  expect(resumableSession()).toBeNull();
});
