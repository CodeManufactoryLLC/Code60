import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createRecordStore, privateRecordFs } from "../src/core/records.js";
import { runningAdapter } from "../src/platform/host.js";
import { flushPrivateWrites, PRIVATE_FILE_MODE, writePrivateFile } from "../src/platform/index.js";

vi.mock("../src/platform/storage.js", async (original) =>
  (await import("./support/quiet-turn-flush.js")).quietTurnFlush(original),
);

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Counts every flush that reaches the drive, whoever asks for it. */
async function driveFlushes(root: string) {
  const probe = await open(join(root, "probe"), "w");
  const sync = vi.spyOn(Object.getPrototypeOf(probe), "sync");
  await probe.close();
  return sync;
}

it("keeps the turn flush's tracking and silences only its flushes to the drive", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-quiet-flush-")));
  directories.push(root);
  await flushPrivateWrites();
  const drive = await driveFlushes(root);
  const file = join(root, "run.json");
  await writePrivateFile(file, "{}", { mode: PRIVATE_FILE_MODE, flag: "wx", durable: true });

  // The flush still finds the file and its folder, once, and nothing reaches the drive.
  const flushed = await flushPrivateWrites();
  expect(flushed.files).toEqual([file]);
  expect(flushed.directories).toContain(root);
  expect(flushed.failures).toEqual([]);
  expect(drive).not.toHaveBeenCalled();
  // Still silent after a test restored its mocks, and for two flushes at once.
  vi.restoreAllMocks();
  const again = await driveFlushes(root);
  await writePrivateFile(join(root, "b.json"), "{}", {
    mode: PRIVATE_FILE_MODE,
    flag: "wx",
    durable: true,
  });
  const [first, second] = await Promise.all([flushPrivateWrites(), flushPrivateWrites()]);
  expect([...first.files, ...second.files]).toEqual([join(root, "b.json")]);
  expect(again).not.toHaveBeenCalled();

  // A flush asked for outside the turn flush, as other storage code does, is still real.
  await runningAdapter().syncFile(file);
  expect(again).toHaveBeenCalledTimes(1);
});

it("silences the flush a run's record store asks for at the end of a turn", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60-quiet-flush-")));
  directories.push(root);
  await flushPrivateWrites();
  const drive = await driveFlushes(root);
  const store = createRecordStore(privateRecordFs(), join(root, "runs"));
  await store.appendEvent({ runId: "r1", at: "t", type: "message", text: "one" });
  await store.flush?.("r1");
  expect(drive).not.toHaveBeenCalled();
  // The store's flush took the file: nothing is left waiting.
  expect((await flushPrivateWrites()).files).toEqual([]);
});
