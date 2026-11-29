import { execFile } from "node:child_process";
import { appendFile, readFile, realpath } from "node:fs/promises";
import { matchesGlob, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Share of changed executable lines that must be covered (the "Sonar way" default). */
export const THRESHOLD = 80;
/** Changes with fewer executable lines than this report coverage but never fail on it. */
export const MIN_EXECUTABLE_LINES = 20;

// The same file configures the coverage collector in vitest.config.ts.
const scope = JSON.parse(await readFile(new URL("./coverage-scope.json", import.meta.url), "utf8"));

/** True for the production files the coverage collector measures. */
export function isMeasuredSource(path) {
  return (
    scope.include.some((glob) => matchesGlob(path, glob)) &&
    !scope.exclude.some((glob) => matchesGlob(path, glob))
  );
}

/**
 * Added or modified line numbers from the hunk headers of a single file's `git diff -U0`.
 * File headers are never parsed: content lines always start with +, - or a space, so only real
 * hunk headers start with "@@", and file names need no decoding.
 */
export function parseHunkLines(diff) {
  const lines = new Set();
  for (const line of diff.split("\n")) {
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let index = 0; index < count; index += 1) lines.add(start + index);
  }
  return lines;
}

/** Entries from NUL-delimited `git diff --name-status -z` output (renames carry two paths). */
export function parseNameStatus(text) {
  const tokens = text.split("\0");
  const entries = [];
  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index++];
    if (!status) break;
    if (status[0] === "R" || status[0] === "C") {
      const oldPath = tokens[index++];
      entries.push({ status: status[0], oldPath, path: tokens[index++] });
    } else entries.push({ status: status[0], path: tokens[index++] });
  }
  return entries.filter((entry) => entry.path);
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

/**
 * Pure gate evaluation. An empty report, or one that omits a changed measured file, is invalid
 * evidence and fails: only instrumented lines in a present report count as executable.
 */
export function newCodeCoverage(changed, lcov) {
  const uncovered = [];
  const missing = [...changed.keys()].filter((file) => !lcov.has(file)).sort();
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
  const enforced = executable >= MIN_EXECUTABLE_LINES;
  const invalid = lcov.size === 0 || missing.length > 0;
  return {
    executable,
    covered,
    percent,
    uncovered,
    missing,
    enforced,
    invalid,
    passed: !invalid && (!enforced || percent >= THRESHOLD),
  };
}

export function formatReport(result) {
  const head = `New-code coverage: ${result.covered}/${result.executable} changed executable lines covered (${result.percent.toFixed(1)}%, required ${THRESHOLD}% when at least ${MIN_EXECUTABLE_LINES} lines change).`;
  const note = result.enforced
    ? ""
    : "\nFewer changed lines than the minimum: reported, not enforced.";
  const invalid = result.invalid
    ? `\nInvalid coverage report: ${result.missing.length ? `no data for ${result.missing.join(", ")}` : "it contains no files"}.`
    : "";
  const list = result.uncovered.length
    ? `\nUncovered new lines:\n${result.uncovered.map((entry) => `  ${entry}`).join("\n")}`
    : "";
  return `${head}${note}${invalid}${list}`;
}

async function git(args, cwd) {
  const { stdout } = await execute("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

async function mergeBase(cwd, revision) {
  return git(["merge-base", revision, "HEAD"], cwd).then(
    (out) => out.trim(),
    () => "",
  );
}

/**
 * Merge base for the comparison. An explicit --base or CODE60_COVERAGE_BASE is authoritative and
 * must resolve; only without one do the PR base, origin/main and main serve as fallbacks.
 */
export async function resolveBase(cwd, argument, env = process.env) {
  const explicit = argument ?? env.CODE60_COVERAGE_BASE;
  if (explicit) {
    const base = await mergeBase(cwd, explicit);
    if (!base) throw new Error(`Base "${explicit}" does not resolve to a merge base with HEAD`);
    return base;
  }
  const candidates = [
    env.GITHUB_BASE_REF && `origin/${env.GITHUB_BASE_REF}`,
    "origin/main",
    "main",
  ];
  for (const candidate of candidates.filter(Boolean)) {
    const base = await mergeBase(cwd, candidate);
    if (base) return base;
  }
  throw new Error("No merge base found; fetch full history or pass --base <ref>");
}

const allLines = async (cwd, path) =>
  new Set(
    Array.from(
      { length: (await readFile(resolve(cwd, path), "utf8")).split("\n").length },
      (_, i) => i + 1,
    ),
  );

/** Changed lines versus the merge base, including uncommitted and untracked source files. */
export async function changedSourceLines(cwd, base) {
  const changed = new Map();
  const status = await git(
    ["diff", "--name-status", "-z", "-M", "--no-ext-diff", base, "--", "src"],
    cwd,
  );
  for (const entry of parseNameStatus(status)) {
    if (entry.status === "D" || !isMeasuredSource(entry.path)) continue;
    const promoted = entry.status === "R" && !isMeasuredSource(entry.oldPath);
    if (promoted) {
      // A move from an unmeasured file (such as a test) makes every line new production code.
      changed.set(entry.path, await allLines(cwd, entry.path));
      continue;
    }
    const paths = [entry.oldPath, entry.path].filter(Boolean).map((path) => `:(literal)${path}`);
    const diff = await git(
      ["diff", "-U0", "--no-color", "--no-ext-diff", "-M", base, "--", ...paths],
      cwd,
    );
    const lines = parseHunkLines(diff);
    if (lines.size) changed.set(entry.path, lines);
  }
  const untracked = await git(
    ["ls-files", "-z", "--others", "--exclude-standard", "--", "src"],
    cwd,
  );
  for (const path of untracked.split("\0").filter(Boolean)) {
    if (isMeasuredSource(path)) changed.set(path, await allLines(cwd, path));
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
    if (flag > 0 && !process.argv[flag + 1]) throw new Error("--base needs a revision");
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
        result.invalid
          ? "New-code coverage gate failed: the coverage report is invalid or incomplete. Run npm run test:coverage."
          : "New-code coverage gate failed. Add tests that exercise the lines listed above.",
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
