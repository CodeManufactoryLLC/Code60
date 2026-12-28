import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// src/application/AGENTS.md: "No Electron imports or UI/HTTP listeners belong here", and
// "application must not ... own new loopback listeners". The gateway module owns them and
// application receives them through ports (such as `McpGatewayPort`).
const APPLICATION = resolve(dirname(fileURLToPath(import.meta.url)), "../src/application");

/** Built-ins whose only use in application would be a socket or listener of its own. */
const SOCKET_MODULES = new Set(["net", "tls", "http2", "dgram"]);
/** HTTP clients may be used (`request`); what opens a server may not. */
const HTTP_MODULES = new Set(["http", "https"]);
const SERVER_NAMES = new Set(["createServer", "Server"]);

/** `import … from` and `export … from`, with the clause between. */
const FROM_RE = /\b(?:import|export)\s+(?:type\s+)?([^"'`;]*?)\s+from\s+["']([^"']+)["']/g;
/** `import "x"`, run for its side effects. */
const BARE_RE = /\bimport\s+["']([^"']+)["']/g;
/**
 * Loads by call: `import("x")`, `require("x")`, `process.getBuiltinModule("x")`. A method named
 * `require` (`private require(id)`) is a definition, not a load.
 */
const LOADER = String.raw`(?:\bimport|(?<![\w.]|(?:private|protected|public|static|async|function)\s+)require|\bgetBuiltinModule)\s*\(\s*`;
const CALL_RE = new RegExp(`${LOADER}(?:["']([^"']+)["']|\`([^\`$]+)\`)`, "g");
/** A load whose module name is computed, so no scan can tell what it opens. */
const COMPUTED_RE = new RegExp(`${LOADER}(?!["'][^"']*["']|\`[^\`$]*\`)`);

function listenerViolations(path: string, text: string): string[] {
  const found: string[] = [];
  const loads: { spec: string; clause?: string }[] = [
    ...[...text.matchAll(FROM_RE)].map((m) => ({ spec: m[2] ?? "", clause: m[1] ?? "" })),
    ...[...text.matchAll(BARE_RE)].map((m) => ({ spec: m[1] ?? "" })),
    ...[...text.matchAll(CALL_RE)].map((m) => ({ spec: m[1] ?? m[2] ?? "" })),
  ];
  for (const { spec, clause } of loads) {
    const name = spec.replace(/^node:/, "");
    if (SOCKET_MODULES.has(name)) found.push(`${path} imports "${spec}"`);
    if (!HTTP_MODULES.has(name)) continue;
    // Only a named clause shows what is used; whole-module, bare and called loads hide it.
    if (clause === undefined || !clause.startsWith("{")) {
      found.push(`${path} loads all of "${spec}"; import only the client functions it uses`);
      continue;
    }
    for (const entry of clause.replace(/[{}]/g, "").split(",")) {
      const imported = entry.trim().replace(/^type\s+/, "");
      if (SERVER_NAMES.has(imported.split(/\s+as\s+/)[0] ?? ""))
        found.push(`${path} imports ${entry.trim()} from "${spec}"`);
    }
  }
  if (COMPUTED_RE.test(text)) found.push(`${path} loads a module by a computed name`);
  if (/\.listen\(/.test(text)) found.push(`${path} calls listen()`);
  return found;
}

const check = (text: string) => listenerViolations("x.ts", text);

describe("application owns no listeners", () => {
  it("recognizes listener imports and calls, and allows HTTP client requests", () => {
    expect(check('import { request } from "node:http";')).toEqual([]);
    expect(check('import { request as httpsRequest } from "node:https";')).toEqual([]);
    expect(check('import { createServer, type Server } from "node:http";')).toEqual([
      'x.ts imports createServer from "node:http"',
      'x.ts imports type Server from "node:http"',
    ]);
    expect(check('import * as http from "node:http";')).toHaveLength(1);
    expect(check('import http, { request } from "node:http";')).toHaveLength(1);
    expect(check('const http = await import("node:http");')).toHaveLength(1);
    expect(check('import { createServer } from "node:net";')).toEqual(['x.ts imports "node:net"']);
    expect(check('server.listen(0, "127.0.0.1");')).toEqual(["x.ts calls listen()"]);
  });

  it("catches modules named without the node: prefix", () => {
    expect(check('import { createServer } from "http";')).toEqual([
      'x.ts imports createServer from "http"',
    ]);
    expect(check('import { connect } from "net";')).toEqual(['x.ts imports "net"']);
    expect(check('import { request } from "http";')).toEqual([]);
  });

  it("catches bare side-effect imports", () => {
    expect(check('import "node:net";')).toEqual(['x.ts imports "node:net"']);
    expect(check('import "node:http";')).toEqual([
      'x.ts loads all of "node:http"; import only the client functions it uses',
    ]);
  });

  it("catches require, dynamic import and getBuiltinModule, and loads by computed name", () => {
    expect(check('const net = require("node:net");')).toEqual(['x.ts imports "node:net"']);
    expect(check('const { createServer } = require("http");')).toHaveLength(1);
    expect(check('await import("node:tls");')).toEqual(['x.ts imports "node:tls"']);
    expect(check('process.getBuiltinModule("node:http2");')).toEqual(['x.ts imports "node:http2"']);
    expect(check("await import(name);")).toEqual(["x.ts loads a module by a computed name"]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text under test holds one.
    expect(check("require(`node:${kind}`);")).toHaveLength(1);
    expect(check("require(`node:net`);")).toEqual(['x.ts imports "node:net"']);
    // Other loads and methods merely named require stay allowed.
    expect(check('process.getBuiltinModule("node:sqlite");')).toEqual([]);
    expect(check("this.require(conversationId);")).toEqual([]);
    expect(check("private require(id: string | null) {")).toEqual([]);
    expect(check("  private async require(scope: Scope, id: string) {")).toEqual([]);
  });

  it("catches re-exports", () => {
    expect(check('export { createServer } from "node:http";')).toEqual([
      'x.ts imports createServer from "node:http"',
    ]);
    expect(check('export * from "node:https";')).toHaveLength(1);
    expect(check('export * from "node:dgram";')).toEqual(['x.ts imports "node:dgram"']);
    expect(check('export { request } from "node:http";')).toEqual([]);
  });

  it("reads type-only imports the same way", () => {
    expect(check('import type { Server } from "node:http";')).toEqual([
      'x.ts imports Server from "node:http"',
    ]);
    expect(check('import type { IncomingMessage } from "node:http";')).toEqual([]);
  });

  it("src/application opens no HTTP server or socket listener", () => {
    const violations = readdirSync(APPLICATION, { withFileTypes: true, recursive: true })
      .filter(
        (e) => e.isFile() && /\.(?:[cm]?tsx?|[cm]?js)$/.test(e.name) && !/\.test\./.test(e.name),
      )
      .flatMap((e) => {
        const path = join(e.parentPath, e.name);
        return listenerViolations(relative(APPLICATION, path), readFileSync(path, "utf8"));
      });
    expect(violations).toEqual([]);
  });
});
