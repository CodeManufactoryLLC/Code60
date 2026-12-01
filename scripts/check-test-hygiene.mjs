import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const BASELINE = "test/hygiene-baseline.json";
const TEST_FILE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;

/** Focus modifiers fail always; sleeps and numeric timeouts are held to a shrinking baseline. */
const ONLY = /\b(?:it|test|describe|suite)\.only\s*\(/;
const SLEEP = /\bsetTimeout\s*\(|\b(?:sleep|delay)\s*\(/g;
const TIMEOUT = /\btimeout\s*:\s*\d[\d_]{3,}|\}\s*,\s*\d[\d_]{3,}\s*\)/g;

/** Source with block comments and whole-line comments blanked, so prose never counts. */
export function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .split("\n")
    .map((line) => (/^\s*\/\//.test(line) ? "" : line))
    .join("\n");
}

const count = (text, pattern) => (text.match(pattern) ?? []).length;

/** Per-file findings for one test file's source. */
export function scanSource(source) {
  const text = stripComments(source);
  return { only: ONLY.test(text), sleep: count(text, SLEEP), timeout: count(text, TIMEOUT) };
}

/**
 * Pure comparison with the checked-in baseline. A file may not gain sleeps or numeric timeouts, a
 * new file may not have any, and a baseline that is higher than reality must be lowered, so the
 * list only ever shrinks.
 */
export function hygieneFailures(findings, baseline) {
  const failures = [];
  for (const [file, found] of Object.entries(findings))
    if (found.only) failures.push(`${file}: remove the .only focus modifier`);
  for (const [rule, advice] of [
    ["sleep", "wait on a condition (expect.poll, vi.waitFor, a readiness file) or use FakeClock"],
    ["timeout", "use a named budget from test/support/budgets.ts"],
  ]) {
    const allowed = baseline?.[rule] ?? {};
    for (const [file, found] of Object.entries(findings)) {
      const limit = allowed[file] ?? 0;
      if (found[rule] > limit)
        failures.push(
          `${file}: ${found[rule]} ${rule} occurrence(s), baseline ${limit}; ${advice}`,
        );
    }
    for (const [file, limit] of Object.entries(allowed)) {
      const actual = findings[file]?.[rule] ?? 0;
      if (actual < limit)
        failures.push(
          `${file}: ${rule} baseline ${limit} is higher than the ${actual} found; lower it with node scripts/check-test-hygiene.mjs --update`,
        );
    }
  }
  return failures;
}

// The scanner's own test holds the forbidden patterns as string fixtures.
const SKIPPED = ["node_modules", "fixtures", "support", "dist", "test-hygiene.test.mjs"];

function* testFiles(directory) {
  for (const entry of readdirSync(directory)) {
    if (SKIPPED.includes(entry)) continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) yield* testFiles(path);
    else if (TEST_FILE.test(entry)) yield path;
  }
}

export function scanRepository(base = root) {
  const findings = {};
  for (const top of ["src", "test"])
    for (const path of testFiles(join(base, top)))
      findings[relative(base, path).replaceAll("\\", "/")] = scanSource(readFileSync(path, "utf8"));
  return findings;
}

/** The baseline that exactly matches the current findings (used by --update). */
export function baselineFrom(findings) {
  const result = { version: 1, sleep: {}, timeout: {} };
  for (const file of Object.keys(findings).sort())
    for (const rule of ["sleep", "timeout"])
      if (findings[file][rule] > 0) result[rule][file] = findings[file][rule];
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const findings = scanRepository();
  const baselinePath = join(root, BASELINE);
  if (process.argv.includes("--update")) {
    const current = JSON.parse(readFileSync(baselinePath, "utf8"));
    // The baseline can only be lowered; raising it needs a reviewed edit of the file itself.
    const failures = hygieneFailures(findings, current);
    if (failures.some((line) => !line.includes("is higher than"))) {
      console.error("Refusing to raise the baseline; fix the new occurrences instead.");
      process.exitCode = 1;
    } else {
      writeFileSync(baselinePath, `${JSON.stringify(baselineFrom(findings), null, 2)}\n`);
      console.log("Lowered the test hygiene baseline.");
    }
  } else {
    let baseline;
    try {
      baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
    } catch {
      console.error(`Test hygiene check failed: ${BASELINE} is missing or invalid.`);
      process.exitCode = 1;
    }
    if (baseline) {
      const failures = hygieneFailures(findings, baseline);
      if (failures.length) {
        console.error(`Test hygiene check failed:\n${failures.join("\n")}`);
        process.exitCode = 1;
      } else console.log("Test hygiene check passed.");
    }
  }
}
