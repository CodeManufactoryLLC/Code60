import { vi } from "vitest";

/**
 * How long a condition may take to come true on Windows when a test names no limit of its own.
 *
 * `vi.waitFor` gives up after one second by default. That is ample where private storage is a
 * file mode, but on Windows each privacy check runs the host helper, and starting a run, a
 * worktree or an agent takes several seconds. The budget stays below the per-test budget in
 * vitest.config.ts, so a condition that never comes true still fails with its own message.
 */
export const WINDOWS_CONDITION_WAIT_MS = 30_000;

// Loaded as a setup file on Windows only; a wait that names its own limit keeps it.
const waitFor = vi.waitFor.bind(vi);
vi.waitFor = ((callback, options) =>
  waitFor(
    callback,
    typeof options === "number" ? options : { timeout: WINDOWS_CONDITION_WAIT_MS, ...options },
  )) as typeof vi.waitFor;
