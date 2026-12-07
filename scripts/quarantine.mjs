import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("..", import.meta.url));

/** Entries of test/quarantine.json; an unreadable file yields none (check-quarantine reports it). */
export function loadQuarantine(root = repository) {
  try {
    const parsed = JSON.parse(readFileSync(join(root, "test/quarantine.json"), "utf8"));
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

/** "exclude" for required runs, "only" for the non-required quarantine job, "" for everything. */
export function quarantineMode(env = process.env) {
  const mode = env.CODE60_QUARANTINE ?? "";
  if (!["", "exclude", "only"].includes(mode))
    throw new Error("CODE60_QUARANTINE must be exclude, only, or unset");
  return mode;
}

/** The name quarantine entries use for the operating system this process runs on. */
export function quarantinePlatform(platform = process.platform) {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

/**
 * Quarantined repository-relative files. Quarantine is per file, not per test. An entry that
 * names a platform is quarantined only there and still gates everywhere else.
 */
export function quarantinedFiles(entries, platform = quarantinePlatform()) {
  return entries
    .filter((entry) => entry.platform === undefined || entry.platform === platform)
    .map((entry) => entry.file);
}

/** Keep or drop `items` (anything mapped to a repository-relative path) for the mode. */
export function applyQuarantine(items, toPath, files, mode) {
  if (mode === "exclude") return items.filter((item) => !files.includes(toPath(item)));
  if (mode === "only") return items.filter((item) => files.includes(toPath(item)));
  return items;
}
