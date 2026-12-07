import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_DAYS, PLATFORMS, quarantineFailures } from "../scripts/check-quarantine.mjs";
import {
  applyQuarantine,
  loadQuarantine,
  quarantinedFiles,
  quarantineMode,
  quarantinePlatform,
} from "../scripts/quarantine.mjs";

const entry = {
  file: "test/desktop.test.ts",
  owner: "someone",
  issue: "https://github.com/CodeManufactoryLLC/Code60/issues/1",
  added: "2026-11-30",
  expires: "2026-12-10",
};
const list = (...entries) => ({ version: 1, entries });
const today = "2026-12-01";

describe("quarantine list validation", () => {
  it("accepts an empty list and a well-formed entry", () => {
    expect(quarantineFailures(list(), today)).toEqual([]);
    expect(quarantineFailures(list(entry), today)).toEqual([]);
  });

  it("rejects an invalid shape and malformed entries", () => {
    expect(quarantineFailures({ version: 2, entries: [] }, today)).toHaveLength(1);
    expect(quarantineFailures({ version: 1 }, today)).toHaveLength(1);
    for (const bad of [
      { ...entry, file: "../outside.test.ts" },
      { ...entry, file: "/abs/x.test.ts" },
      { ...entry, file: "scripts/x.mjs" },
      { ...entry, owner: " " },
      { ...entry, issue: "not a url" },
      { ...entry, added: "yesterday" },
      { ...entry, expires: undefined },
    ])
      expect(quarantineFailures(list(bad), today), JSON.stringify(bad)).not.toEqual([]);
  });

  it("accepts a named platform and rejects an unknown one", () => {
    for (const platform of PLATFORMS)
      expect(quarantineFailures(list({ ...entry, platform }), today)).toEqual([]);
    for (const platform of ["win32", "all", "", 7])
      expect(quarantineFailures(list({ ...entry, platform }), today)[0]).toContain("platform");
  });

  it("quarantines a platform's entry only on that platform", () => {
    const entries = [
      { ...entry, file: "test/everywhere.test.ts" },
      { ...entry, file: "test/windows.test.ts", platform: "windows" },
    ];
    expect(quarantinedFiles(entries, "windows")).toEqual([
      "test/everywhere.test.ts",
      "test/windows.test.ts",
    ]);
    expect(quarantinedFiles(entries, "linux")).toEqual(["test/everywhere.test.ts"]);
    expect(quarantinePlatform("win32")).toBe("windows");
    expect(quarantinePlatform("darwin")).toBe("macos");
    expect(quarantinePlatform("linux")).toBe("linux");
    expect(PLATFORMS).toContain(quarantinePlatform());
  });

  it("enforces the 14 day limit and fails an expired entry", () => {
    expect(MAX_DAYS).toBe(14);
    expect(quarantineFailures(list({ ...entry, expires: "2026-12-14" }), today)).toEqual([]);
    expect(quarantineFailures(list({ ...entry, expires: "2026-12-15" }), today)[0]).toContain(
      "at most 14 days",
    );
    const expired = quarantineFailures(list(entry), "2026-12-11");
    expect(expired[0]).toContain("expired on 2026-12-10");
    expect(quarantineFailures(list(entry), "2026-12-10")).toEqual([]);
  });

  it("rejects duplicates and entries whose file no longer exists", () => {
    expect(quarantineFailures(list(entry, entry), today)[0]).toContain("more than once");
    expect(quarantineFailures(list(entry), today, () => false)[0]).toContain("does not exist");
  });

  it("the checked-in list is valid today", () => {
    const actual = JSON.parse(readFileSync(new URL("./quarantine.json", import.meta.url), "utf8"));
    expect(quarantineFailures(actual, new Date().toISOString().slice(0, 10), () => true)).toEqual(
      [],
    );
  });
});

describe("quarantine selection", () => {
  const files = ["test/a.test.ts", "test/b.test.ts"];
  const all = ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts"];
  const same = (value) => value;

  it("excludes in required runs, selects only in the quarantine job, keeps all otherwise", () => {
    expect(applyQuarantine(all, same, files, "exclude")).toEqual(["test/c.test.ts"]);
    expect(applyQuarantine(all, same, files, "only")).toEqual(files);
    expect(applyQuarantine(all, same, files, "")).toEqual(all);
    expect(applyQuarantine(all, same, [], "exclude")).toEqual(all);
  });

  it("reads the mode from the environment and rejects anything else", () => {
    expect(quarantineMode({})).toBe("");
    expect(quarantineMode({ CODE60_QUARANTINE: "exclude" })).toBe("exclude");
    expect(quarantineMode({ CODE60_QUARANTINE: "only" })).toBe("only");
    expect(() => quarantineMode({ CODE60_QUARANTINE: "skip" })).toThrow("exclude, only, or unset");
  });

  it("lists files from entries and tolerates a missing list file", () => {
    expect(quarantinedFiles([entry])).toEqual([entry.file]);
    expect(loadQuarantine("/nonexistent-code60-root")).toEqual([]);
  });
});
