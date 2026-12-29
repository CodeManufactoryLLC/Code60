import { randomBytes } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runningAdapter } from "./host.js";
import {
  appendPrivateFile,
  atomicReplace,
  createPrivateDirectory,
  createPrivateFileSync,
  flushPrivateWrites,
  hostAdapterFor,
  renameFile,
  verifyPrivateSync,
  writePrivateFile,
} from "./index.js";

/**
 * A new private directory in the system's temporary folder, by its real path. On Windows a
 * mkdtemp directory inherits the temporary folder's access list, so nothing made inside it is
 * owner-only; the port's private directory is 0700 on POSIX, as mkdtemp makes it. Six random
 * characters, as mkdtemp adds, keep socket paths made inside as short.
 */
async function privateTemporaryDirectory(prefix: string, parent: string = tmpdir()) {
  const path = join(parent, `${prefix}${randomBytes(3).toString("hex")}`);
  await createPrivateDirectory(path);
  return realpath(path);
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
describe("exclusive private directories", () => {
  it("reports EEXIST for synchronous private file creation without changing its contents", async () => {
    const root = await mkdtemp(join(tmpdir(), "code60-exclusive-file-"));
    directories.push(root);
    const file = join(root, "memory.sqlite");
    createPrivateFileSync(file);
    await writeFile(file, "saved database");
    expect(() => createPrivateFileSync(file)).toThrowError(
      expect.objectContaining({ code: "EEXIST" }),
    );
    expect(await readFile(file, "utf8")).toBe("saved database");
  });
  it("creates one private directory and reports EEXIST without touching an existing one", async () => {
    const root = await mkdtemp(join(tmpdir(), "code60-exclusive-"));
    directories.push(root);
    const lock = join(root, "lock");
    await createPrivateDirectory(lock);
    await writeFile(join(lock, "owner"), "first");
    await expect(createPrivateDirectory(lock)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(join(lock, "owner"), "utf8")).toBe("first");
    await expect(createPrivateDirectory(join(root, "missing", "lock"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    // Windows ignores modes and keeps the directory private by its access list.
    if (process.platform !== "win32") expect((await stat(lock)).mode & 0o077).toBe(0);
    expect(hostAdapterFor(process.platform).ownerOnly(lock, await lstat(lock))).toBe(true);
  });
});

it("preserves the destination when atomic rename fails", async () => {
  // Private, so the files written inside are owner-only on Windows too.
  const root = await privateTemporaryDirectory("code60-atomic-");
  directories.push(root);
  const old = join(root, "record");
  const next = join(root, "next");
  await writePrivateFile(old, "old", { mode: 0o600, flag: "wx" });
  await writePrivateFile(next, "next", { mode: 0o600, flag: "wx" });
  const error = new Error("disk failure");
  await expect(
    atomicReplace(next, old, async () => {
      throw error;
    }),
  ).rejects.toBe(error);
  expect(await readFile(old, "utf8")).toBe("old");
  await atomicReplace(next, old);
  await appendPrivateFile(old, " saved", { mode: 0o600 });
  expect(await readFile(old, "utf8")).toBe("next saved");
  expect(() => verifyPrivateSync(old)).not.toThrow();
});

it("replaces through the host with a caller's own rename, as it does without one", async () => {
  // The host's replace is what rides out a Windows refusal while a file is open. A caller that
  // injects its file system must get that too, with its rename as the one the host calls.
  const replaceFile = vi.spyOn(runningAdapter(), "replaceFile");
  try {
    const root = await privateTemporaryDirectory("code60-atomic-");
    directories.push(root);
    const old = join(root, "record");
    const next = join(root, "next");
    await writePrivateFile(old, "old", { mode: 0o600, flag: "wx" });
    await writePrivateFile(next, "next", { mode: 0o600, flag: "wx" });
    const renames: string[] = [];
    await atomicReplace(next, old, async (from, to) => {
      renames.push(`${from} -> ${to}`);
      await rename(from, to);
    });
    expect(renames).toEqual([`${next} -> ${old}`]);
    expect(replaceFile).toHaveBeenCalledExactlyOnceWith(next, old, {
      rename: expect.any(Function),
    });
    expect(await readFile(old, "utf8")).toBe("next");
  } finally {
    replaceFile.mockRestore();
  }
});

describe("the turn flush (#1162)", () => {
  const PRIVATE = { mode: 0o600 } as const;
  const DURABLE = { ...PRIVATE, durable: true } as const;
  let root: string;

  /** Spies on the two flushes the host does; they still run, unless a test replaces one. */
  function watch() {
    return {
      file: vi.spyOn(runningAdapter(), "syncFile"),
      directory: vi.spyOn(runningAdapter(), "syncDirectory"),
    };
  }
  const paths = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(([path]) => path);

  beforeEach(async () => {
    root = await privateTemporaryDirectory("code60-flush-");
    directories.push(root);
    // The pending set is the module's: start each test with nothing waiting.
    await flushPrivateWrites();
  });
  let pendingTurn: Promise<void> | undefined;
  afterEach(async () => {
    // Vitest reports the test's failure, but a timeout does not cancel in-flight I/O.
    // Join it before restoring spies and letting the outer hook remove the directory.
    if (pendingTurn) await Promise.allSettled([pendingTurn]);
    pendingTurn = undefined;
    vi.restoreAllMocks();
  });

  // 500 sequential disk appends exceeded 5 s under load. Keep Windows' existing budget.
  // Like process.test.ts, tests in src cannot import test/support/budgets.ts.
  const TURN_FLUSH_BUDGET_MS = process.platform === "win32" ? 60_000 : 15_000;
  it("flushes nothing while files are written, then each written file once", {
    timeout: TURN_FLUSH_BUDGET_MS,
  }, ({ signal }) => {
    pendingTurn = verifyTurn(signal);
    return pendingTurn;
  });

  async function verifyTurn(signal: AbortSignal) {
    const synced = watch();
    const record = join(root, "run.json");
    const events = join(root, "events.jsonl");
    for (let save = 0; save < 3; save++) {
      signal.throwIfAborted();
      const temporary = join(root, `${save}.tmp`);
      await writePrivateFile(temporary, `{"save":${save}}\n`, { ...DURABLE, flag: "wx" });
      signal.throwIfAborted();
      await atomicReplace(temporary, record);
    }
    for (let line = 0; line < 500; line++) {
      signal.throwIfAborted();
      await appendPrivateFile(events, "{}\n", DURABLE);
    }
    signal.throwIfAborted();
    expect(synced.file).not.toHaveBeenCalled();
    expect(synced.directory).not.toHaveBeenCalled();

    const flushed = await flushPrivateWrites();
    expect(paths(synced.file).sort()).toEqual([events, record]);
    // The folder holds the renamed and the new names; its parent holds the folder's own name.
    expect(paths(synced.directory).sort()).toEqual([dirname(root), root].sort());
    expect(flushed).toEqual({
      files: expect.arrayContaining([events, record]),
      directories: expect.arrayContaining([root, dirname(root)]),
      failures: [],
    });
    expect(await readFile(record, "utf8")).toBe('{"save":2}\n');

    // Nothing is left waiting, and a folder already flushed is not flushed for its name again.
    signal.throwIfAborted();
    await flushPrivateWrites();
    expect(synced.file).toHaveBeenCalledTimes(2);
    signal.throwIfAborted();
    await appendPrivateFile(events, "{}\n", DURABLE);
    signal.throwIfAborted();
    await flushPrivateWrites();
    expect(paths(synced.file).slice(2)).toEqual([events]);
    expect(paths(synced.directory).slice(2)).toEqual([root]);
  }

  it("follows a durable file through a plain rename and a caller's own rename", async () => {
    const synced = watch();
    const first = join(root, "first.tmp");
    const second = join(root, "second.tmp");
    await writePrivateFile(first, "1", { ...DURABLE, flag: "wx" });
    await renameFile(first, join(root, "first.json"));
    await writePrivateFile(second, "2", { ...DURABLE, flag: "wx" });
    await atomicReplace(second, join(root, "second.json"), renameFile);
    await flushPrivateWrites();
    expect(paths(synced.file).sort()).toEqual([
      join(root, "first.json"),
      join(root, "second.json"),
    ]);
  });

  it("leaves a file written without the durable option alone", async () => {
    const synced = watch();
    const temporary = join(root, "cache.tmp");
    await writePrivateFile(temporary, "{}", { ...PRIVATE, flag: "wx" });
    await atomicReplace(temporary, join(root, "cache.json"));
    await appendPrivateFile(join(root, "log.jsonl"), "{}\n", PRIVATE);
    expect(await flushPrivateWrites()).toEqual({ files: [], directories: [], failures: [] });
    expect(synced.file).not.toHaveBeenCalled();
    expect(synced.directory).not.toHaveBeenCalled();
  });

  it("does not fail on a file or a folder that was deleted before the flush", async () => {
    const synced = watch();
    const kept = join(root, "kept.jsonl");
    const gone = join(root, "gone.tmp");
    const folder = join(root, "chat");
    await createPrivateDirectory(folder);
    await appendPrivateFile(kept, "{}\n", DURABLE);
    await writePrivateFile(gone, "{}", { ...DURABLE, flag: "wx" });
    await appendPrivateFile(join(folder, "events.jsonl"), "{}\n", DURABLE);
    await rm(gone);
    await rm(folder, { recursive: true });
    const flushed = await flushPrivateWrites();
    expect(flushed.failures).toEqual([]);
    expect(flushed.files).toEqual([kept]);
    // Where the system can open a folder (macOS, Linux), the deleted one is found missing and
    // left out. Windows cannot: its folder flush does nothing and never looks at the folder, so
    // the deleted one is listed with the others, and still nothing fails.
    const cannotOpenFolders = process.platform === "win32";
    expect(flushed.directories.sort()).toEqual(
      [dirname(root), root, ...(cannotOpenFolders ? [folder] : [])].sort(),
    );
    expect(paths(synced.directory).sort()).toEqual([dirname(root), folder, root].sort());
    expect(synced.file).toHaveBeenCalledTimes(3);
  });

  it("reports a flush that fails, flushes the rest, and does not throw", async () => {
    const refused = join(root, "refused.jsonl");
    const fine = join(root, "fine.jsonl");
    const error = Object.assign(new Error("input/output error"), { code: "EIO" });
    const real = runningAdapter().syncFile;
    const file = vi
      .spyOn(runningAdapter(), "syncFile")
      .mockImplementation((path) => (path === refused ? Promise.reject(error) : real(path)));
    await appendPrivateFile(refused, "{}\n", DURABLE);
    await appendPrivateFile(fine, "{}\n", DURABLE);
    const flushed = await flushPrivateWrites();
    expect(flushed.failures).toEqual([{ path: refused, error }]);
    expect(flushed.files).toEqual([fine]);
    // A failed file is not kept for the next flush: it would fail every turn.
    file.mockClear();
    expect((await flushPrivateWrites()).failures).toEqual([]);
    expect(file).not.toHaveBeenCalled();
  });

  it("runs one flush at a time, and a later one takes only what was written since", async () => {
    const synced = watch();
    const first = join(root, "first.jsonl");
    const second = join(root, "second.jsonl");
    await appendPrivateFile(first, "{}\n", DURABLE);
    const one = flushPrivateWrites();
    await appendPrivateFile(second, "{}\n", DURABLE);
    const [a, b] = await Promise.all([one, flushPrivateWrites()]);
    expect(a.files).toEqual([first]);
    expect(b.files).toEqual([second]);
    expect(synced.file).toHaveBeenCalledTimes(2);
  });

  it("keeps a durable file whose rename lands while a flush has its temporary name", async () => {
    const temporary = join(root, "run.tmp");
    const target = join(root, "run.json");
    const real = runningAdapter().syncFile;
    const file = vi.spyOn(runningAdapter(), "syncFile").mockImplementation(async (path) => {
      // The writer's rename lands just as the flush reaches the temporary file.
      if (path === temporary) await atomicReplace(temporary, target);
      await real(path);
    });
    await writePrivateFile(temporary, "{}", { ...DURABLE, flag: "wx" });
    const during = await flushPrivateWrites();
    expect(during.failures).toEqual([]);
    expect(during.files).toEqual([]);
    // The same flush still flushes the folder, so the new name is durable.
    expect(during.directories).toContain(root);
    // The contents were not flushed under either name, so the file waits under its new name.
    const next = await flushPrivateWrites();
    expect(next.files).toEqual([target]);
    expect(paths(file)).toEqual([temporary, target]);
    expect((await flushPrivateWrites()).files).toEqual([]);
  });

  it("keeps a durable file whose rename lands after a flush took its temporary name", async () => {
    const synced = watch();
    const temporary = join(root, "chat.tmp");
    const target = join(root, "chat.json");
    await writePrivateFile(temporary, "{}", { ...DURABLE, flag: "wx" });
    // A flush runs between the writer's two steps, and an empty one follows it.
    expect((await flushPrivateWrites()).files).toEqual([temporary]);
    expect((await flushPrivateWrites()).files).toEqual([]);
    await atomicReplace(temporary, target);
    // The contents are on the drive, but the new name is not until its folder is flushed.
    const next = await flushPrivateWrites();
    expect(next.files).toEqual([target]);
    expect(next.directories).toEqual([root]);
    expect(paths(synced.file)).toEqual([temporary, target]);
    // A file that was never renamed is flushed once, not again by a later flush.
    expect((await flushPrivateWrites()).files).toEqual([]);
  });

  it("flushes through the host: a file on every system, a folder where the system can", async () => {
    const file = join(root, "run.json");
    await writeFile(file, "{}");
    for (const os of ["darwin", "linux", "win32"]) {
      const host = hostAdapterFor(os);
      // Windows cannot open a folder from Node, and NTFS journals the rename itself.
      if (os === "win32")
        await expect(host.syncDirectory(join(root, "missing"))).resolves.toBeUndefined();
      if (os === "win32" || os === process.platform) await host.syncFile(file);
      await expect(host.syncFile(join(root, "missing"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
});
