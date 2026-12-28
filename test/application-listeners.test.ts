import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// src/application/AGENTS.md: "No Electron imports or UI/HTTP listeners belong here", and
// "application must not ... own new loopback listeners". The gateway module owns them and
// application receives them through ports (such as `McpGatewayPort`).
const APPLICATION = resolve(dirname(fileURLToPath(import.meta.url)), "../src/application");

/** Built-ins whose only use in application would be a socket or listener of its own. */
const SOCKET_MODULES = ["node:net", "node:tls", "node:http2", "node:dgram"];
/** HTTP clients may be used (`request`); what opens a server may not. */
const SERVER_NAMES = new Set(["createServer", "Server"]);

const IMPORT_RE =
  /import\s+([^"'`;]*?)\s+from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

function listenerViolations(path: string, text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(IMPORT_RE)) {
    const clause = match[1] ?? "";
    const spec = match[2] ?? match[3] ?? "";
    if (SOCKET_MODULES.includes(spec)) found.push(`${path} imports "${spec}"`);
    if (spec !== "node:http" && spec !== "node:https") continue;
    if (match[3] !== undefined || !clause.startsWith("{"))
      found.push(`${path} imports all of "${spec}"; import only the client functions it uses`);
    for (const entry of clause.replace(/[{}]/g, "").split(",")) {
      const name = entry.trim().replace(/^type\s+/, "");
      if (SERVER_NAMES.has(name.split(/\s+as\s+/)[0] ?? ""))
        found.push(`${path} imports ${entry.trim()} from "${spec}"`);
    }
  }
  if (/\.listen\(/.test(text)) found.push(`${path} calls listen()`);
  return found;
}

describe("application owns no listeners", () => {
  it("recognizes listener imports and calls, and allows HTTP client requests", () => {
    expect(listenerViolations("x.ts", 'import { request } from "node:http";')).toEqual([]);
    expect(
      listenerViolations("x.ts", 'import { request as httpsRequest } from "node:https";'),
    ).toEqual([]);
    expect(
      listenerViolations("x.ts", 'import { createServer, type Server } from "node:http";'),
    ).toEqual([
      'x.ts imports createServer from "node:http"',
      'x.ts imports type Server from "node:http"',
    ]);
    expect(listenerViolations("x.ts", 'import * as http from "node:http";')).toHaveLength(1);
    expect(listenerViolations("x.ts", 'const http = await import("node:http");')).toHaveLength(1);
    expect(listenerViolations("x.ts", 'import { createServer } from "node:net";')).toEqual([
      'x.ts imports "node:net"',
    ]);
    expect(listenerViolations("x.ts", 'server.listen(0, "127.0.0.1");')).toEqual([
      "x.ts calls listen()",
    ]);
  });

  it("src/application opens no HTTP server or socket listener", () => {
    const violations = readdirSync(APPLICATION, { withFileTypes: true, recursive: true })
      .filter((e) => e.isFile() && /\.(?:tsx?|mts|mjs)$/.test(e.name) && !/\.test\./.test(e.name))
      .flatMap((e) => {
        const path = join(e.parentPath, e.name);
        return listenerViolations(relative(APPLICATION, path), readFileSync(path, "utf8"));
      });
    expect(violations).toEqual([]);
  });
});
