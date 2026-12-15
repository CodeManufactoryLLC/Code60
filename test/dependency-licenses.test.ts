// Fails when a production dependency brings a license nobody has reviewed (KB-OPS-022). Code60 is
// Apache-2.0; a new license here needs a person to decide it fits, and NOTICE may need a line.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type LockEntry = { license?: string; dev?: boolean; link?: boolean };
const LOCK = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as {
  packages: Record<string, LockEntry>;
};

/** Licenses any production dependency may carry. OFL-1.1 covers the IBM Plex fonts. */
const PERMISSIVE = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "OFL-1.1",
  "Python-2.0",
  "Unlicense",
]);

/** Reviewed exceptions: a license allowed only for packages under one name prefix. */
const REVIEWED: readonly { prefix: string; license: string; reason: string }[] = [
  {
    prefix: "@img/sharp-",
    license: "LGPL-3.0-or-later",
    reason: "libvips prebuilt binaries, loaded by sharp for @huggingface/transformers",
  },
];

const nameOf = (path: string) => path.slice(path.lastIndexOf("node_modules/") + 13);

/** Whether an SPDX expression is satisfied: any OR branch whose AND terms are all allowed. */
function allowed(expression: string, permitted: (license: string) => boolean): boolean {
  const bare = expression.trim().replace(/^\((.*)\)$/, "$1");
  if (/[()]/.test(bare)) return false;
  return bare
    .split(" OR ")
    .some((branch) => branch.split(" AND ").every((term) => permitted(term.trim())));
}

describe("production dependency licenses", () => {
  const production = Object.entries(LOCK.packages).filter(
    ([path, entry]) => path !== "" && !entry.dev && !entry.link,
  );

  it("reads a non-empty production tree from the lockfile", () => {
    expect(production.length).toBeGreaterThan(100);
  });

  it("allows only permissive licenses and reviewed exceptions", () => {
    const unreviewed = production
      .filter(([path, entry]) => {
        const name = nameOf(path);
        const permitted = (license: string) =>
          PERMISSIVE.has(license) ||
          REVIEWED.some((rule) => name.startsWith(rule.prefix) && rule.license === license);
        return !entry.license || !allowed(entry.license, permitted);
      })
      .map(([path, entry]) => `${nameOf(path)}: ${entry.license ?? "no license"}`);
    expect(unreviewed, "add a reviewed exception only after checking the license").toEqual([]);
  });

  it("keeps every reviewed exception in use", () => {
    for (const rule of REVIEWED)
      expect(
        production.some(
          ([path, entry]) =>
            nameOf(path).startsWith(rule.prefix) && entry.license?.includes(rule.license),
        ),
        rule.prefix,
      ).toBe(true);
  });

  it("reads SPDX expressions the way the check relies on", () => {
    const mit = (license: string) => license === "MIT";
    expect(allowed("MIT", mit)).toBe(true);
    expect(allowed("(MIT OR GPL-3.0)", mit)).toBe(true);
    expect(allowed("MIT AND GPL-3.0", mit)).toBe(false);
    expect(allowed("GPL-3.0", mit)).toBe(false);
    expect(allowed("(MIT OR (GPL-3.0 AND MIT))", mit)).toBe(false);
  });
});
