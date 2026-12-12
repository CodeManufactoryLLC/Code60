// Keeps the versioned-surface registry in step with the code it describes (KB-GOV-006, VER-1.1.1 to
// VER-1.1.5). Agents and contributors must not weaken these checks to pass a gate (VER-8.1.3).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VERSIONED_SURFACES } from "../src/contracts/versions.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");

/**
 * Entries that still fall short of KB-GOV-006. Lower this as gaps close; raising it needs a reason
 * in the pull request (VER-1.1.4).
 */
const GAP_CEILING = 20;

/** Production source files under `src/`, as repository-relative paths with forward slashes. */
function productionSources(): string[] {
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx|mts|mjs)$/.test(entry.name) && !/\.test\.[a-z]+$/.test(entry.name))
        files.push(relative(ROOT, path).split("\\").join("/"));
    }
  };
  walk(resolve(ROOT, "src"));
  return files;
}

describe("versioned surfaces (KB-GOV-006)", () => {
  it("gives every surface a unique kebab-case id", () => {
    const ids = VERSIONED_SURFACES.map((surface) => surface.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
  });

  it("finds every source file and marker in the code (VER-1.1.1, VER-1.1.5)", () => {
    const missing: string[] = [];
    for (const surface of VERSIONED_SURFACES) {
      for (const { file, marker } of surface.sources) {
        if (!existsSync(resolve(ROOT, file))) missing.push(`${surface.id}: ${file} does not exist`);
        else if (!read(file).includes(marker))
          missing.push(`${surface.id}: ${file} does not contain ${JSON.stringify(marker)}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("describes a gap for every surface with no version scheme (VER-1.1.3)", () => {
    const unexplained = VERSIONED_SURFACES.filter(
      (surface) => surface.scheme === "none" && !surface.gap?.trim(),
    ).map((surface) => surface.id);
    expect(unexplained).toEqual([]);
    for (const surface of VERSIONED_SURFACES) expect(surface.mismatch.trim()).not.toBe("");
  });

  it("keeps the number of known gaps from growing (VER-1.1.4)", () => {
    const gaps = VERSIONED_SURFACES.filter((surface) => surface.gap !== undefined).length;
    expect(gaps).toBeLessThanOrEqual(GAP_CEILING);
  });

  it("registers every exported *_VERSION, *_VERSIONS and *_FORMAT constant (VER-1.1.2)", () => {
    const registered = new Set(
      VERSIONED_SURFACES.flatMap((surface) =>
        surface.sources.flatMap(({ file, marker }) =>
          [...marker.matchAll(/\b[A-Z][A-Z0-9_]*\b/g)].map(([name]) => `${file}#${name}`),
        ),
      ),
    );
    const declaration = /^export const ([A-Z][A-Z0-9_]*_(?:VERSION|VERSIONS|FORMAT))\b/gm;
    const unregistered = productionSources().flatMap((file) =>
      [...read(file).matchAll(declaration)]
        .map(([, name]) => `${file}#${name}`)
        .filter((key) => !registered.has(key)),
    );
    expect(unregistered).toEqual([]);
  });
});
