/**
 * Named wait budgets for tests that depend on real processes, in milliseconds.
 *
 * These are provisional: they keep the values the tests already used, now with one place to
 * change them. Replace each with the measured p99 duration times three once the flake ledger
 * (Phase 1 of the test reliability plan) records real durations.
 *
 * Windows gets longer waits: private storage and process starts cost far more there, and its
 * per-test budget is 60 s (vitest.config.ts).
 */
/** Condition waits in unit tests: shorter than Vitest's default 5 s per-test timeout. */
export const UNIT_CONDITION_WAIT_MS = process.platform === "win32" ? 30_000 : 4_000;
/** Condition waits that depend on a real child process starting or stopping. */
export const PROCESS_CONDITION_WAIT_MS = process.platform === "win32" ? 45_000 : 20_000;
/**
 * One run of the pre-commit hook: Git starts a shell, and npm starts once per gate, ten times in
 * all. Each npm start takes about a second on Windows.
 */
export const HOOK_RUN_BUDGET_MS = process.platform === "win32" ? 45_000 : 15_000;
/** A test that runs the hook twice. */
export const HOOK_TEST_BUDGET_MS = 2 * HOOK_RUN_BUDGET_MS + 10_000;
/** Tests that load and validate a large tool's configuration schema several times over. */
export const SCHEMA_VALIDATION_BUDGET_MS = 20_000;
/**
 * One sidebar navigation settling in the browser: every request it started has finished and React
 * has stopped committing. Seeded transcript loads under amd64 emulation take tens of seconds.
 */
export const NAVIGATION_SETTLE_BUDGET_MS = 120_000;
/** The whole navigation performance journey, from onboarding through every measured step. */
export const NAVIGATION_JOURNEY_BUDGET_MS = 15 * 60_000;
/**
 * One campaign journey in the browser. The longest follows a campaign from its creation through
 * a restart to its archive, which takes 55 to 60 s on a CI host.
 */
export const CAMPAIGN_JOURNEY_BUDGET_MS = 90_000;
/** A cold preview image build downloads the pinned Linux layers and compiles the application. */
export const SERVER_BUILD_BUDGET_MS = 10 * 60_000;
/** Allow for the image build, proxy pull and two launches around the browser workflow. */
export const SERVER_JOURNEY_BUDGET_MS = SERVER_BUILD_BUDGET_MS + 3 * CAMPAIGN_JOURNEY_BUDGET_MS;
/**
 * The Archive journey: three projects, a campaign and an assistant set up, then every restore and
 * delete path, with light and dark screenshots when asked for.
 */
export const ARCHIVE_JOURNEY_BUDGET_MS = 240_000;
/**
 * The File Explorer opening, scrolling or closing a folder of 2,000 entries (the backend's
 * per-folder listing cap), including the listing round trip. Generous so slow CI hosts pass;
 * the measured times are recorded as test annotations.
 */
export const FILE_TREE_LARGE_FOLDER_BUDGET_MS = 5_000;
/**
 * A chat action whose reply was lost, until the page gives up asking the backend how it ended
 * (about 8 s of lookups in `reconciledOperationRequest`) and reports the outcome as unknown.
 */
export const CHAT_RECONCILE_BUDGET_MS = 20_000;
/** The HTML preview reloading after its file changes on disk: it waits for the next files poll (every 5 s), so allow two poll intervals plus margin. */
export const FILE_POLL_WAIT_MS = 15_000;
