import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  formatReport,
  isMeasuredSource,
  newCodeCoverage,
  parseChangedLines,
  parseLcov,
} from "../scripts/check-new-coverage.mjs";

const run = promisify(execFile);

function lcovFor(file, hits) {
  return `SF:${file}\n${Object.entries(hits)
    .map(([line, count]) => `DA:${line},${count}`)
    .join("\n")}\nend_of_record\n`;
}
function changedFor(file, from, count) {
  return new Map([[file, new Set(Array.from({ length: count }, (_, i) => from + i))]]);
}

describe("new-code coverage gate", () => {
  it("measures only production source files", () => {
    expect(isMeasuredSource("src/core/run.ts")).toBe(true);
    expect(isMeasuredSource("src/renderer/view.tsx")).toBe(true);
    expect(isMeasuredSource("src/core/run.test.ts")).toBe(false);
    expect(isMeasuredSource("src/contracts/types.d.ts")).toBe(false);
    expect(isMeasuredSource("test/fakes.ts")).toBe(false);
    expect(isMeasuredSource("scripts/check-new-coverage.mjs")).toBe(false);
  });

  it("parses added and modified lines, ignoring deletions, tests and other directories", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3,2 +3,3 @@",
      "@@ -10 +11 @@",
      "@@ -20,2 +22,0 @@",
      "diff --git a/src/a.test.ts b/src/a.test.ts",
      "+++ b/src/a.test.ts",
      "@@ -1 +1,5 @@",
      "diff --git a/src/gone.ts b/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,4 +0,0 @@",
    ].join("\n");
    expect([...parseChangedLines(diff).get("src/a.ts")]).toEqual([3, 4, 5, 11]);
    expect([...parseChangedLines(diff).keys()]).toEqual(["src/a.ts"]);
  });

  it("parses lcov with absolute or relative paths", () => {
    const lcov = parseLcov(
      `${lcovFor("/repo/src/a.ts", { 1: 2, 2: 0 })}${lcovFor("src/b.ts", { 5: 1 })}`,
      "/repo",
    );
    expect(lcov.get("src/a.ts").get(2)).toBe(0);
    expect(lcov.get("src/b.ts").get(5)).toBe(1);
  });

  it("passes at exactly 80% and fails just below, naming each uncovered line", () => {
    const hits = (uncovered) =>
      Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [i + 1, uncovered.includes(i + 1) ? 0 : 1]),
      );
    const changed = changedFor("src/a.ts", 1, 25);
    const atLimit = newCodeCoverage(
      changed,
      parseLcov(lcovFor("src/a.ts", hits([1, 2, 3, 4, 5])), "/repo"),
    );
    expect(atLimit).toMatchObject({ executable: 25, covered: 20, passed: true });
    const below = newCodeCoverage(
      changed,
      parseLcov(lcovFor("src/a.ts", hits([1, 2, 3, 4, 5, 6])), "/repo"),
    );
    expect(below.passed).toBe(false);
    expect(below.uncovered).toEqual([
      "src/a.ts:1",
      "src/a.ts:2",
      "src/a.ts:3",
      "src/a.ts:4",
      "src/a.ts:5",
      "src/a.ts:6",
    ]);
    expect(formatReport(below)).toContain("src/a.ts:6");
  });

  it("reports but never enforces changes under 20 executable lines", () => {
    const result = newCodeCoverage(
      changedFor("src/a.ts", 1, 19),
      parseLcov(
        lcovFor("src/a.ts", Object.fromEntries(Array.from({ length: 19 }, (_, i) => [i + 1, 0]))),
        "/repo",
      ),
    );
    expect(result).toMatchObject({ executable: 19, covered: 0, enforced: false, passed: true });
    expect(formatReport(result)).toContain("reported, not enforced");
  });

  it("ignores changed lines that are not executable, such as comments and types", () => {
    const result = newCodeCoverage(
      changedFor("src/a.ts", 1, 30),
      parseLcov(lcovFor("src/a.ts", { 7: 0 }), "/repo"),
    );
    expect(result.executable).toBe(1);
  });

  it("the command checks real git changes against lcov and never needs a baseline file", async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-new-coverage-")));
    try {
      const git = (...args) => run("git", args, { cwd: directory });
      await git("init", "-q", "-b", "main");
      await git("config", "user.email", "t@example.test");
      await git("config", "user.name", "t");
      await git("config", "commit.gpgsign", "false");
      await mkdir(join(directory, "scripts"));
      await mkdir(join(directory, "src"));
      await mkdir(join(directory, "coverage"));
      await writeFile(
        join(directory, "scripts", "check-new-coverage.mjs"),
        await readFile(new URL("../scripts/check-new-coverage.mjs", import.meta.url), "utf8"),
      );
      await writeFile(join(directory, "src", "a.ts"), "export const a = 1;\n");
      await git("add", ".");
      await git("commit", "-q", "-m", "base");
      const body = Array.from({ length: 24 }, (_, i) => `export const v${i} = ${i};`).join("\n");
      await writeFile(join(directory, "src", "a.ts"), `export const a = 1;\n${body}\n`);
      const execute = () =>
        run(
          process.execPath,
          [join(directory, "scripts", "check-new-coverage.mjs"), "--base", "main"],
          {
            timeout: 10_000,
          },
        ).then(
          (result) => ({ code: 0, ...result }),
          (error) => error,
        );
      const lcov = join(directory, "coverage", "lcov.info");
      await writeFile(
        lcov,
        lcovFor("src/a.ts", Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i + 1, 1]))),
      );
      expect((await execute()).code).toBe(0);
      await writeFile(
        lcov,
        lcovFor(
          "src/a.ts",
          Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i + 1, i < 10 ? 0 : 1])),
        ),
      );
      const failing = await execute();
      expect(failing.code).toBe(1);
      expect(failing.stdout).toContain("src/a.ts:2");
      expect(failing.stderr).toContain("gate failed");
      await rm(lcov);
      expect((await execute()).code).toBe(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
