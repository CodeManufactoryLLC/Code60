import { AsyncLocalStorage } from "node:async_hooks";
import { runningAdapter } from "../../src/platform/host.js";

type Storage = typeof import("../../src/platform/storage.js");

/**
 * For a test file that runs thousands of agent turns on real private files: the turn flush
 * (`flushPrivateWrites`) still tracks every durable file and runs once per turn, but the file and
 * folder flushes it asks the host for do nothing. On macOS each one empties the drive's cache
 * (about 4 to 7 ms), which made two files 45 s slower without testing anything new: the real
 * flush is covered by `test/turn-flush.test.ts` and `src/platform/storage.test.ts`.
 *
 * Only flushes made from inside `flushPrivateWrites` are silenced. Every other caller of the
 * host's folder flush (guarded files, private state, installation files) still reaches the drive.
 *
 * Use as the factory of a module mock, in the test file itself:
 *
 *   vi.mock("../src/platform/storage.js", async (original) =>
 *     (await import("./support/quiet-turn-flush.js")).quietTurnFlush(original));
 *
 * It replaces two functions of this test file's own copy of the host adapter and leaves them
 * replaced: a test file has its own module instances, and `vi.restoreAllMocks()` in a test must
 * not bring the slow flush back half way through the file.
 *
 * That relies on Vitest's per-file isolation, which this repository runs with. With isolation
 * off (`--no-isolate`, `isolate: false`) the adapter would be shared, and the replaced functions
 * would leak into every test file that runs after this one in the same worker.
 */
export async function quietTurnFlush(original: () => Promise<unknown>): Promise<Storage> {
  const actual = (await original()) as Storage;
  const flushing = new AsyncLocalStorage<true>();
  const host = runningAdapter();
  const { syncFile, syncDirectory } = host;
  host.syncFile = (path) => (flushing.getStore() ? Promise.resolve() : syncFile(path));
  host.syncDirectory = (...call) =>
    flushing.getStore() ? Promise.resolve() : syncDirectory(...call);
  return {
    ...actual,
    flushPrivateWrites: () => flushing.run(true, () => actual.flushPrivateWrites()),
  };
}
