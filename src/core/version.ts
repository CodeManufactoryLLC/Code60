import { readFileSync } from "node:fs";

/** The Code60 version. `package.json` is the only place it is set. */
export const CODE60_VERSION: string = readVersion();

/**
 * The newest run.json format this version reads and writes. Raise it only when older Code60
 * versions could no longer read new records correctly. Format 7 pins Factory verification settings.
 * Format 6 pins workflow model settings.
 * Format 5 protects active amendments. Format 4 preserves pending Work Owner decisions.
 * Format 3 protects Factory agent budgets against downgrade. Format 2 added parent and child
 * records and the workflow fields. Format 1 records stay readable, and a record that uses
 * none of the format 2 fields is still written as format 1.
 */
export const RUN_RECORD_FORMAT = 7;

function readVersion(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  const version = (manifest as { version?: unknown } | null)?.version;
  if (typeof version !== "string") throw new Error("package.json has no version");
  return version;
}
