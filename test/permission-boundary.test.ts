import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

/** Places that may answer ACP permission requests: the ACP client, Commuter, and kernel K3. */
const ANSWERERS = ["agents", "commuter", join("core", "kernel")];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Files that register a permission handler. */
function permissionAnswerers(files: Record<string, string>): string[] {
  return Object.entries(files)
    .filter(([path, text]) => {
      const inside = ANSWERERS.some((root) => path === root || path.startsWith(`${root}${sep}`));
      return !inside && /\.onPermission\s*\(/.test(text);
    })
    .map(([path]) => path)
    .sort();
}

it("only the kernel answers ACP permission requests outside agents and Commuter (KB-ARCH-013, SEC-2.2)", () => {
  const files = Object.fromEntries(
    sources(SRC).map((path) => [relative(SRC, path), readFileSync(path, "utf8")]),
  );
  expect(Object.keys(files).length).toBeGreaterThan(100);
  expect(permissionAnswerers(files)).toEqual([]);
});

it("flags a handler registered anywhere else, including other core files", () => {
  const handler = 'session.onPermission(async () => "allow");';
  expect(
    permissionAnswerers({
      [join("agents", "acp-client.ts")]: handler,
      [join("commuter", "engine.ts")]: handler,
      [join("core", "kernel", "permissions.ts")]: handler,
      [join("core", "run.ts")]: "bindPermissions(session, decide);",
      [join("core", "workflow-engine.ts")]: handler,
      [join("application", "agent-connection.ts")]: "session.onPermission (handler)",
      [join("core", "kernel-shadow.ts")]: handler,
    }),
  ).toEqual([
    join("application", "agent-connection.ts"),
    join("core", "kernel-shadow.ts"),
    join("core", "workflow-engine.ts"),
  ]);
});
