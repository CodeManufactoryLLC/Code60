import { spawnSync } from "node:child_process";
import { loadQuarantine, quarantinedFiles } from "./quarantine.mjs";

// Runs only the quarantined tests (non-required job) so they keep producing data.
const files = quarantinedFiles(loadQuarantine());
if (!files.length) {
  console.log("No quarantined tests.");
} else {
  const env = { ...process.env, CODE60_QUARANTINE: "only" };
  let status = 0;
  const unit = files.filter((file) => !file.endsWith(".e2e.ts"));
  const browser = files.filter((file) => file.endsWith(".e2e.ts"));
  if (unit.length)
    status ||=
      spawnSync("npx", ["vitest", "run", "--passWithNoTests"], { env, stdio: "inherit" }).status ??
      1;
  if (browser.length)
    status ||= spawnSync("npx", ["playwright", "test"], { env, stdio: "inherit" }).status ?? 1;
  process.exitCode = status;
}
