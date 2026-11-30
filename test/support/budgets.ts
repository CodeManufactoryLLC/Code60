/**
 * Named wait budgets for tests that depend on real processes, in milliseconds.
 *
 * These are provisional: they keep the values the tests already used, now with one place to
 * change them. Replace each with the measured p99 duration times three once the flake ledger
 * (Phase 1 of the test reliability plan) records real durations.
 */
/** Cold `npm run dev` start: PTY helper, tsc and a full Vite build on a CI macOS runner. */
export const DEV_BACKEND_READINESS_MS = 90_000;
/** Browser refresh after a renderer source change in the dev server. */
export const DEV_RENDERER_REFRESH_MS = 20_000;
/** Backend restart after a backend source change in the dev server. */
export const DEV_BACKEND_RESTART_MS = 30_000;
