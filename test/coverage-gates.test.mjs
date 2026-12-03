import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  formatReport,
  isMeasuredSource,
  newCodeCoverage,
  parseHunkLines,
  parseLcov,
  parseNameStatus,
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
const allHits = (count, hit = 1) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, hit]));
const lines = (count, label = "v") =>
  `${Array.from({ length: count }, (_, i) => `export const ${label}${i} = ${i};`).join("\n")}\n`;

describe("new-code coverage gate, pure evaluation", () => {
  it("measures exactly the files the collector measures, from the shared scope file", async () => {
    const scope = JSON.parse(
      await readFile(new URL("../scripts/coverage-scope.json", import.meta.url), "utf8"),
    );
    const config = await readFile(new URL("../vitest.config.ts", import.meta.url), "utf8");
    expect(config).toContain("scope.include");
    expect(config).toContain("scope.exclude");
    expect(scope.include).toEqual(["src/**/*.{ts,tsx,cts,mjs}"]);
    expect(isMeasuredSource("src/core/run.ts")).toBe(true);
    expect(isMeasuredSource("src/renderer/view.tsx")).toBe(true);
    expect(isMeasuredSource("src/core/run.test.ts")).toBe(false);
    expect(isMeasuredSource("src/contracts/types.d.ts")).toBe(false);
    expect(isMeasuredSource("test/fakes.ts")).toBe(false);
    expect(isMeasuredSource("scripts/check-new-coverage.mjs")).toBe(false);
  });

  it("reads only hunk headers, so header-like content never hides later hunks", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3,2 +3,3 @@",
      "+++ added text that looks like a header",
      "@@ -10 +11 @@",
      "@@ -20,2 +22,0 @@",
    ].join("\n");
    expect([...parseHunkLines(diff)]).toEqual([3, 4, 5, 11]);
  });

  it("parses NUL-delimited name-status output including renames", () => {
    expect(
      parseNameStatus("M\0src/a b.ts\0R100\0src/old.test.ts\0src/new.ts\0D\0src/gone.ts\0"),
    ).toEqual([
      { status: "M", path: "src/a b.ts" },
      { status: "R", oldPath: "src/old.test.ts", path: "src/new.ts" },
      { status: "D", path: "src/gone.ts" },
    ]);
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
    expect(below.uncovered).toEqual([1, 2, 3, 4, 5, 6].map((line) => `src/a.ts:${line}`));
    expect(formatReport(below)).toContain("src/a.ts:6");
  });

  it("reports but never enforces changes under 20 executable lines", () => {
    const result = newCodeCoverage(
      changedFor("src/a.ts", 1, 19),
      parseLcov(lcovFor("src/a.ts", allHits(19, 0)), "/repo"),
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

  it("treats an empty report or a report missing a changed file as invalid evidence", () => {
    const changed = changedFor("src/a.ts", 1, 25);
    const empty = newCodeCoverage(changed, parseLcov("", "/repo"));
    expect(empty).toMatchObject({ invalid: true, passed: false });
    const truncated = newCodeCoverage(
      changed,
      parseLcov(lcovFor("src/other.ts", allHits(25)), "/repo"),
    );
    expect(truncated).toMatchObject({ invalid: true, passed: false, missing: ["src/a.ts"] });
    expect(formatReport(truncated)).toContain("no data for src/a.ts");
  });
});

describe("new-code coverage gate, real git and the command", () => {
  async function repository() {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-new-coverage-")));
    const git = (...args) => run("git", args, { cwd: directory });
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "t@example.test");
    await git("config", "user.name", "t");
    await git("config", "commit.gpgsign", "false");
    await mkdir(join(directory, "scripts"));
    await mkdir(join(directory, "src"));
    await mkdir(join(directory, "coverage"));
    for (const name of ["check-new-coverage.mjs", "coverage-scope.json"])
      await writeFile(
        join(directory, "scripts", name),
        await readFile(new URL(`../scripts/${name}`, import.meta.url), "utf8"),
      );
    const execute = (...args) =>
      run(process.execPath, [join(directory, "scripts", "check-new-coverage.mjs"), ...args], {
        timeout: 10_000,
        // Fixture runs must never append to the real CI job summary.
        env: { ...process.env, GITHUB_STEP_SUMMARY: "", CODE60_COVERAGE_BASE: "" },
      }).then(
        (result) => ({ code: 0, ...result }),
        (error) => error,
      );
    const lcov = (text) => writeFile(join(directory, "coverage", "lcov.info"), text);
    return {
      directory,
      git,
      execute,
      lcov,
      cleanup: () => rm(directory, { recursive: true, force: true }),
    };
  }
  async function commitBase(repo, files) {
    for (const [name, text] of Object.entries(files))
      await writeFile(join(repo.directory, name), text);
    await repo.git("add", ".");
    await repo.git("commit", "-q", "-m", "base");
  }

  it("checks real git changes against lcov and never needs a baseline file", async () => {
    const repo = await repository();
    try {
      await commitBase(repo, { "src/a.ts": "export const a = 1;\n" });
      await writeFile(join(repo.directory, "src", "a.ts"), `export const a = 1;\n${lines(24)}`);
      await repo.lcov(lcovFor("src/a.ts", allHits(25)));
      expect((await repo.execute("--base", "main")).code).toBe(0);
      await repo.lcov(
        lcovFor(
          "src/a.ts",
          Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i + 1, i < 10 ? 0 : 1])),
        ),
      );
      const failing = await repo.execute("--base", "main");
      expect(failing.code).toBe(1);
      expect(failing.stdout).toContain("src/a.ts:2");
      expect(failing.stderr).toContain("gate failed");
    } finally {
      await repo.cleanup();
    }
  });

  it("fails on empty, malformed, missing, and truncated coverage reports", async () => {
    const repo = await repository();
    try {
      await commitBase(repo, { "src/a.ts": "export const a = 1;\n" });
      await writeFile(join(repo.directory, "src", "a.ts"), `export const a = 1;\n${lines(24)}`);
      await repo.lcov("");
      expect((await repo.execute("--base", "main")).code).toBe(1);
      await repo.lcov("this is not lcov\n");
      expect((await repo.execute("--base", "main")).code).toBe(1);
      await repo.lcov(lcovFor("src/unrelated.ts", allHits(25)));
      const truncated = await repo.execute("--base", "main");
      expect(truncated.code).toBe(1);
      expect(truncated.stdout).toContain("no data for src/a.ts");
      await rm(join(repo.directory, "coverage", "lcov.info"));
      expect((await repo.execute("--base", "main")).code).toBe(1);
    } finally {
      await repo.cleanup();
    }
  });

  it("measures file names with spaces and non-ASCII characters, tracked and untracked", async () => {
    const repo = await repository();
    try {
      const tracked = "src/with space é.ts";
      await commitBase(repo, { [tracked]: "export const a = 1;\n" });
      await writeFile(join(repo.directory, tracked), `export const a = 1;\n${lines(24)}`);
      await writeFile(join(repo.directory, "src", "ünïcode new.ts"), lines(25, "n"));
      await repo.lcov(
        `${lcovFor(tracked, allHits(25, 0))}${lcovFor("src/ünïcode new.ts", allHits(25, 0))}`,
      );
      const result = await repo.execute("--base", "main");
      expect(result.code).toBe(1);
      expect(result.stdout).toContain(`${tracked}:2`);
      expect(result.stdout).toContain("src/ünïcode new.ts:1");
    } finally {
      await repo.cleanup();
    }
  });

  it("keeps reading later hunks after added text that looks like a file header", async () => {
    const repo = await repository();
    try {
      const original = lines(30);
      await commitBase(repo, { "src/h.ts": original });
      const edited = original.split("\n");
      edited[1] = "++ not a header";
      edited[19] = "export const changed = 20;";
      await writeFile(join(repo.directory, "src", "h.ts"), edited.join("\n"));
      await repo.lcov(lcovFor("src/h.ts", allHits(30)));
      expect((await repo.execute("--base", "main")).stdout).toContain("2/2 changed executable");
      await repo.lcov(lcovFor("src/h.ts", { ...allHits(30), 20: 0 }));
      expect((await repo.execute("--base", "main")).stdout).toContain("src/h.ts:20");
    } finally {
      await repo.cleanup();
    }
  });

  it("counts a file moved from an unmeasured path into production source as new code", async () => {
    const repo = await repository();
    try {
      await commitBase(repo, { "src/example.test.ts": lines(25, "t") });
      await rename(
        join(repo.directory, "src", "example.test.ts"),
        join(repo.directory, "src", "example.ts"),
      );
      await repo.lcov(lcovFor("src/example.ts", allHits(25, 0)));
      const promoted = await repo.execute("--base", "main");
      expect(promoted.code).toBe(1);
      expect(promoted.stdout).toContain("src/example.ts:1");
      // A rename inside production source stays an ordinary, unchanged file.
      await repo.git("add", "-A");
      await repo.git("commit", "-q", "-m", "promoted");
      await rename(
        join(repo.directory, "src", "example.ts"),
        join(repo.directory, "src", "renamed.ts"),
      );
      await repo.git("add", "-A"); // git pairs a rename only once the new path is tracked
      await repo.lcov(lcovFor("src/renamed.ts", allHits(25, 0)));
      const moved = await repo.execute("--base", "HEAD");
      expect(moved.code).toBe(0);
      expect(moved.stdout).toContain("0/0 changed executable");
    } finally {
      await repo.cleanup();
    }
  });

  it("treats an explicit base as authoritative instead of falling back to main", async () => {
    const repo = await repository();
    try {
      await commitBase(repo, { "src/a.ts": "export const a = 1;\n" });
      await repo.lcov(lcovFor("src/a.ts", allHits(1)));
      expect((await repo.execute("--base", "main")).code).toBe(0);
      const bad = await repo.execute("--base", "no-such-ref");
      expect(bad.code).toBe(1);
      expect(bad.stderr).toContain('Base "no-such-ref" does not resolve');
      expect((await repo.execute("--base")).code).toBe(1);
    } finally {
      await repo.cleanup();
    }
  });

  it("judges a merge queue entry on its own commit, not on the entries ahead of it", async () => {
    const repo = await repository();
    try {
      await commitBase(repo, {
        "src/a.ts": "export const a = 1;\n",
        "src/b.ts": "export const b = 1;\n",
      });
      // The entry ahead of this one adds untested lines; this entry adds tested ones on top.
      await writeFile(join(repo.directory, "src", "a.ts"), `export const a = 1;\n${lines(24)}`);
      await repo.git("commit", "-qam", "entry ahead");
      await writeFile(
        join(repo.directory, "src", "b.ts"),
        `export const b = 1;\n${lines(24, "w")}`,
      );
      await repo.git("commit", "-qam", "this entry");
      await repo.lcov(lcovFor("src/a.ts", allHits(25, 0)) + lcovFor("src/b.ts", allHits(25)));
      // HEAD~2 is main as the queue found it, before either entry.
      const againstMain = await repo.execute("--base", "HEAD~2");
      expect(againstMain.code).toBe(1);
      expect(againstMain.stdout).toContain("src/a.ts:2");
      // ci.yml sets CODE60_COVERAGE_BASE to HEAD^ for merge_group runs.
      expect((await repo.execute("--base", "HEAD^")).code).toBe(0);
    } finally {
      await repo.cleanup();
    }
  });
});

describe("history for the base comparison", () => {
  it("every job that runs npm run check checks out full history", async () => {
    const root = new URL("../.github/workflows/", import.meta.url);
    for (const file of ["ci.yml", "release.yml"]) {
      const workflow = parse(await readFile(new URL(file, root), "utf8"));
      for (const [name, job] of Object.entries(workflow.jobs)) {
        const steps = job.steps ?? [];
        if (!steps.some((step) => step.run === "npm run check")) continue;
        const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
        expect(checkout.with["fetch-depth"], `${file} job ${name}`).toBe(0);
      }
    }
  });
});
