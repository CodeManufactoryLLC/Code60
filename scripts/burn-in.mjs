import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveBase } from "./check-new-coverage.mjs";
import { loadQuarantine, quarantinedFiles } from "./quarantine.mjs";

/** Runs per changed file when there are few; fewer when many, to stay inside the job timeout. */
export const RUNS = 20;
export const MANY_FILES = 10;
export const RUNS_FOR_MANY = 5;

const VITEST_FILE = /^(?:src|test)\/.+\.(?:test|spec)\.(?:ts|tsx|js|mjs)$/;

/** Vitest files among changed paths, minus quarantined ones (those are already known flaky). */
export function selectTestFiles(paths, quarantined = []) {
  return [...new Set(paths)]
    .filter((path) => VITEST_FILE.test(path) && !quarantined.includes(path))
    .sort();
}

export const runsFor = (fileCount, requested = RUNS) =>
  fileCount > MANY_FILES ? Math.min(requested, RUNS_FOR_MANY) : requested;

/** Vitest arguments for one shuffled, retry-free burn-in iteration. */
export function vitestArguments(files, seed) {
  return ["vitest", "run", "--sequence.shuffle", `--sequence.seed=${seed}`, "--retry=0", ...files];
}

const root = fileURLToPath(new URL("..", import.meta.url));

/** Added, copied or modified test files since the merge base, including uncommitted ones. */
async function changedTestFiles(base) {
  const result = spawnSync(
    "git",
    ["diff", "--name-only", "-z", "--diff-filter=ACMR", base, "--", "src", "test"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const tracked = result.stdout.split("\0").filter(Boolean);
  const untracked = spawnSync(
    "git",
    ["ls-files", "-z", "--others", "--exclude-standard", "--", "src", "test"],
    {
      cwd: root,
      encoding: "utf8",
    },
  )
    .stdout.split("\0")
    .filter(Boolean);
  return [...tracked, ...untracked];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const base = await resolveBase(root, process.env.CODE60_BURN_IN_BASE || undefined);
    const files = selectTestFiles(
      await changedTestFiles(base),
      quarantinedFiles(loadQuarantine(root)),
    );
    if (!files.length) {
      console.log("No new or changed unit test files to burn in.");
    } else {
      const runs = runsFor(files.length, Number(process.env.CODE60_BURN_IN_RUNS) || RUNS);
      console.log(
        `Burning in ${files.length} test file(s) ${runs} times, shuffled, without retries:\n${files.join("\n")}`,
      );
      // The same prerequisites as npm test; only paid when there is something to burn in.
      for (const [command, args] of [
        ["npm", ["run", "build:distribution"]],
        ["node", ["scripts/build-pty-helper.mjs"]],
      ])
        if (spawnSync(command, args, { cwd: root, stdio: "inherit" }).status !== 0)
          throw new Error(`${command} ${args.join(" ")} failed`);
      const seedBase = Number(process.env.GITHUB_RUN_ID ?? Date.now()) % 1_000_000;
      for (let run = 1; run <= runs; run += 1) {
        const seed = seedBase * 100 + run;
        const result = spawnSync("npx", vitestArguments(files, seed), {
          cwd: root,
          stdio: "inherit",
        });
        if (result.status !== 0) {
          console.error(
            `Burn-in failed on run ${run} of ${runs} (seed ${seed}). Reproduce with: npx ${vitestArguments(files, seed).join(" ")}`,
          );
          process.exitCode = 1;
          break;
        }
      }
      if (!process.exitCode) console.log(`Burn-in passed: ${runs} of ${runs} runs.`);
    }
  } catch (error) {
    console.error(
      `Burn-in could not run: ${error instanceof Error ? error.message : "unknown error"}.`,
    );
    process.exitCode = 1;
  }
}
