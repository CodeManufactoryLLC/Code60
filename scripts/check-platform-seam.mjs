import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripComments } from "./check-test-hygiene.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const BASELINE = "test/platform-seam-baseline.json";
const SOURCE_FILE = /\.(?:[cm]?ts|tsx|mjs)$/;
const TEST_FILE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;

/**
 * OS-specific constructs that belong behind the host platform port (KB-ARCH-009). Each is held to
 * a shrinking baseline outside src/platform; the advice names the port member to use instead.
 */
export const RULES = {
  platform: {
    pattern: /\bprocess\.(?:platform|arch)\b|\bos\.(?:platform|arch)\s*\(/g,
    advice: "ask hostPlatform() (os, arch, target, pathKey) instead of reading the process",
  },
  signal: {
    pattern: /["'`]SIG[A-Z]+[0-9]*["'`]/g,
    advice: "use onTerminationRequest, forceStop or the owned-process helpers from platform",
  },
  mode: {
    pattern: /\b0o[0-7]{3,4}n?\b/g,
    advice: "use the PRIVATE_*_MODE constants or the mode predicates from platform",
  },
  identity: {
    pattern: /\b(?:getuid|geteuid|getgid|getegid)\b|\b(?:chmod|chown|lchown|fchmod)\s*\(/g,
    advice: "use the ownership predicates from platform",
  },
  posix: {
    pattern:
      /["'`]\/(?:usr|bin|sbin|opt|dev|proc|etc)\/|\bxdg-open\b|\bO_NOFOLLOW\b|\bO_NONBLOCK\b|\bprocess\.kill\s*\(/g,
    advice: "ask hostPlatform() for the path, flag or process operation",
  },
  service: {
    pattern: /\blaunchctl\b|\bsystemctl\b/g,
    advice: "Code60 registers no operating-system service (SEC-1.2.7)",
  },
};

const count = (text, pattern) => (text.match(pattern) ?? []).length;

/** Per-rule counts for one production source file. */
export function scanSource(source) {
  const text = stripComments(source);
  return Object.fromEntries(
    Object.entries(RULES).map(([rule, { pattern }]) => [rule, count(text, pattern)]),
  );
}

/**
 * Pure comparison with the checked-in baseline. A file may not gain a construct, a new file may not
 * have any, and a baseline higher than reality must be lowered, so the list only ever shrinks.
 */
export function seamFailures(findings, baseline) {
  const failures = [];
  for (const [rule, { advice }] of Object.entries(RULES)) {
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
          `${file}: ${rule} baseline ${limit} is higher than the ${actual} found; lower it with node scripts/check-platform-seam.mjs --update`,
        );
    }
  }
  return failures;
}

function* sourceFiles(directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (SOURCE_FILE.test(entry) && !TEST_FILE.test(entry) && !entry.endsWith(".d.mts"))
      yield path;
  }
}

/** Every production source file under src/ except the platform module, which owns these constructs. */
export function scanRepository(base = root) {
  const findings = {};
  for (const entry of readdirSync(join(base, "src"))) {
    const directory = join(base, "src", entry);
    if (entry === "platform" || !statSync(directory).isDirectory()) continue;
    for (const path of sourceFiles(directory))
      findings[relative(base, path).replaceAll("\\", "/")] = scanSource(readFileSync(path, "utf8"));
  }
  return findings;
}

/** The baseline that exactly matches the current findings (used by --update). */
export function baselineFrom(findings) {
  const result = { version: 1 };
  for (const rule of Object.keys(RULES)) {
    result[rule] = {};
    for (const file of Object.keys(findings).sort())
      if (findings[file][rule] > 0) result[rule][file] = findings[file][rule];
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const findings = scanRepository();
  const baselinePath = join(root, BASELINE);
  if (process.argv.includes("--update")) {
    const current = JSON.parse(readFileSync(baselinePath, "utf8"));
    // The baseline can only be lowered; raising it needs a reviewed edit of the file itself.
    const failures = seamFailures(findings, current);
    if (failures.some((line) => !line.includes("is higher than"))) {
      console.error("Refusing to raise the baseline; move the new constructs behind the port.");
      process.exitCode = 1;
    } else {
      writeFileSync(baselinePath, `${JSON.stringify(baselineFrom(findings), null, 2)}\n`);
      console.log("Lowered the platform seam baseline.");
    }
  } else {
    let baseline;
    try {
      baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
    } catch {
      console.error(`Platform seam check failed: ${BASELINE} is missing or invalid.`);
      process.exitCode = 1;
    }
    if (baseline) {
      const failures = seamFailures(findings, baseline);
      if (failures.length) {
        console.error(`Platform seam check failed:\n${failures.join("\n")}`);
        process.exitCode = 1;
      } else console.log("Platform seam check passed.");
    }
  }
}
