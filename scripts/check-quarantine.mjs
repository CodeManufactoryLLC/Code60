import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Longest a test may stay quarantined before it must be fixed, deleted, or re-justified. */
export const MAX_DAYS = 14;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISSUE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/;
const day = (text) => Date.parse(`${text}T00:00:00Z`);
/** Where an entry applies: one operating system, or every one when it names none. */
export const PLATFORMS = ["linux", "macos", "windows"];

/** Pure validation of the quarantine list; `today` is YYYY-MM-DD and `exists` checks a path. */
export function quarantineFailures(list, today, exists = () => true) {
  if (list?.version !== 1 || !Array.isArray(list.entries))
    return ["test/quarantine.json must have version 1 and an entries array"];
  const failures = [];
  const seen = new Set();
  for (const [index, entry] of list.entries.entries()) {
    const label = `entry ${index + 1} (${typeof entry?.file === "string" ? entry.file : "no file"})`;
    const fail = (message) => failures.push(`${label}: ${message}`);
    if (
      typeof entry?.file !== "string" ||
      !/^(?:src|test)\/[^\0]+\.(?:test|e2e)\.[cm]?[jt]sx?$/.test(entry.file) ||
      entry.file.split("/").includes("..")
    ) {
      fail("file must be a repository-relative test file under src/ or test/");
      continue;
    }
    if (seen.has(entry.file)) fail("listed more than once");
    seen.add(entry.file);
    if (!exists(entry.file)) fail("file does not exist; delete the entry");
    if (typeof entry.owner !== "string" || !entry.owner.trim()) fail("owner is required");
    if (entry.platform !== undefined && !PLATFORMS.includes(entry.platform))
      fail(`platform must be one of ${PLATFORMS.join(", ")}, or left out for all of them`);
    if (!ISSUE.test(entry.issue ?? "")) fail("issue must be a GitHub issue URL");
    if (!DATE.test(entry.added ?? "") || !DATE.test(entry.expires ?? "")) {
      fail("added and expires must be YYYY-MM-DD dates");
      continue;
    }
    if (day(entry.expires) - day(entry.added) > MAX_DAYS * 864e5)
      fail(`expires must be at most ${MAX_DAYS} days after added`);
    if (day(entry.expires) < day(today))
      fail(`expired on ${entry.expires}: fix it, delete it, or re-justify with a new expiry`);
  }
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  try {
    const list = JSON.parse(readFileSync(join(root, "test/quarantine.json"), "utf8"));
    const failures = quarantineFailures(list, new Date().toISOString().slice(0, 10), (file) =>
      existsSync(join(root, file)),
    );
    if (failures.length) {
      console.error(`Quarantine check failed:\n${failures.join("\n")}`);
      process.exitCode = 1;
    } else console.log(`Quarantine list is valid (${list.entries.length} entries).`);
  } catch {
    console.error("Quarantine check failed: test/quarantine.json is missing or not valid JSON.");
    process.exitCode = 1;
  }
}
