import { execFile } from "node:child_process";
import { appendFile, readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Share of changed executable lines that must be covered (the "Sonar way" default). */
export const THRESHOLD = 80;
/** Changes with fewer executable lines than this report coverage but never fail on it. */
export const MIN_EXECUTABLE_LINES = 20;

const SOURCE = /^src\/.*\.(?:ts|tsx|cts|mjs)$/;
const EXCLUDED = /\.(?:test|spec)\.[^/]+$|\.d\.m?ts$/;

/** True for the production files the coverage gate measures (mirrors vitest coverage include/exclude). */
export function isMeasuredSource(path) {
  return SOURCE.test(path) && !EXCLUDED.test(path);
}

/** Added or modified line numbers per measured file from `git diff -U0` output. */
export function parseChangedLines(diff) {
  const changed = new Map();
  let file = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const path = line.slice(4).replace(/^b\//, "");
      file = path === "/dev/null" || !isMeasuredSource(path) ? null : path;
    } else if (file && line.startsWith("@@")) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!match) continue;
      const start = Number(match[1]);
      const count = match[2] === undefined ? 1 : Number(match[2]);
      const lines = changed.get(file) ?? new Set();
      for (let index = 0; index < count; index += 1) lines.add(start + index);
      changed.set(file, lines);
    }
  }
  return changed;
}

/** Hit counts per instrumented (executable) line per file from lcov text. */
export function parseLcov(text, root) {
  const normalizedRoot = `${root.replaceAll("\\", "/").replace(/\/$/, "")}/`;
  const files = new Map();
  let current = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("SF:")) {
      const path = line.slice(3).replaceAll("\\", "/").replace(normalizedRoot, "");
      current = files.get(path) ?? new Map();
      files.set(path, current);
    } else if (current && line.startsWith("DA:")) {
      const [number, hits] = line.slice(3).split(",");
      current.set(Number(number), Number(hits));
    } else if (line === "end_of_record") current = null;
  }
  return files;
}

/** Pure gate evaluation: which changed executable lines are covered, and does the PR pass. */
export function newCodeCoverage(changed, lcov, options = {}) {
  const threshold = options.threshold ?? THRESHOLD;
  const minimum = options.minimumLines ?? MIN_EXECUTABLE_LINES;
  const uncovered = [];
  let executable = 0;
  let covered = 0;
  for (const [file, lines] of [...changed].sort(([a], [b]) => a.localeCompare(b))) {
    const hits = lcov.get(file);
    if (!hits) continue;
    for (const line of [...lines].sort((a, b) => a - b)) {
      if (!hits.has(line)) continue;
      executable += 1;
      if (hits.get(line) > 0) covered += 1;
      else uncovered.push(`${file}:${line}`);
    }
  }
  const percent = executable === 0 ? 100 : (covered / executable) * 100;
  const enforced = executable >= minimum;
  return {
    executable,
    covered,
    percent,
    uncovered,
    enforced,
    passed: !enforced || percent >= threshold,
  };
}

export function formatReport(result, options = {}) {
  const threshold = options.threshold ?? THRESHOLD;
  const minimum = options.minimumLines ?? MIN_EXECUTABLE_LINES;
  const head = `New-code coverage: ${result.covered}/${result.executable} changed executable lines covered (${result.percent.toFixed(1)}%, required ${threshold}% when at least ${minimum} lines change).`;
  const note = result.enforced
    ? ""
    : "\nFewer changed lines than the minimum: reported, not enforced.";
  const list = result.uncovered.length
    ? `\nUncovered new lines:\n${result.uncovered.map((entry) => `  ${entry}`).join("\n")}`
    : "";
  return `${head}${note}${list}`;
}

async function git(args, cwd) {
  const { stdout } = await execute("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** Merge base against the first resolvable candidate: --base, env, the PR base, then main. */
export async function resolveBase(cwd, argument, env = process.env) {
  const candidates = [
    argument,
    env.CODE60_COVERAGE_BASE,
    env.GITHUB_BASE_REF && `origin/${env.GITHUB_BASE_REF}`,
    "origin/main",
    "main",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const base = await git(["merge-base", candidate, "HEAD"], cwd).then(
      (out) => out.trim(),
      () => "",
    );
    if (base) return base;
  }
  throw new Error("No merge base found; fetch full history or pass --base <ref>");
}

/** Changed lines versus the merge base, including uncommitted and untracked source files. */
export async function changedSourceLines(cwd, base) {
  const changed = parseChangedLines(
    await git(["diff", "-U0", "--no-color", "--no-ext-diff", base, "--", "src"], cwd),
  );
  const untracked = (await git(["ls-files", "--others", "--exclude-standard", "--", "src"], cwd))
    .split("\n")
    .filter(isMeasuredSource);
  for (const path of untracked) {
    const text = await readFile(resolve(cwd, path), "utf8");
    changed.set(path, new Set(Array.from({ length: text.split("\n").length }, (_, i) => i + 1)));
  }
  return changed;
}

async function summaryLine(root) {
  try {
    const summary = JSON.parse(
      await readFile(resolve(root, "coverage/coverage-summary.json"), "utf8"),
    );
    const { statements, branches, functions, lines } = summary.total;
    return `Overall coverage (informational, not gated): statements ${statements.pct}%, branches ${branches.pct}%, functions ${functions.pct}%, lines ${lines.pct}%.`;
  } catch {
    return "Overall coverage summary unavailable.";
  }
}

// ESM canonicalizes symlinked roots (including macOS /var); argv does not.
const invoked = process.argv[1]
  ? await realpath(resolve(process.argv[1])).catch(() => undefined)
  : undefined;
if (invoked && invoked === (await realpath(fileURLToPath(import.meta.url)))) {
  try {
    const root = await realpath(fileURLToPath(new URL("..", import.meta.url)));
    const flag = process.argv.indexOf("--base");
    const base = await resolveBase(root, flag > 0 ? process.argv[flag + 1] : undefined);
    const lcov = parseLcov(await readFile(resolve(root, "coverage/lcov.info"), "utf8"), root);
    const result = newCodeCoverage(await changedSourceLines(root, base), lcov);
    const report = `${formatReport(result)}\n${await summaryLine(root)}`;
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY)
      await appendFile(
        process.env.GITHUB_STEP_SUMMARY,
        `### Coverage\n\n\`\`\`\n${report}\n\`\`\`\n`,
      );
    if (!result.passed) {
      console.error(
        "New-code coverage gate failed. Add tests that exercise the lines listed above.",
      );
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(
      `New-code coverage gate could not run: ${error instanceof Error ? error.message : "unknown error"}. Run npm run test:coverage.`,
    );
    process.exitCode = 1;
  }
}
