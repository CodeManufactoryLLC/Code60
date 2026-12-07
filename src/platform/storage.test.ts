import { randomBytes } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runningAdapter } from "./host.js";
import {
  appendPrivateFile,
  atomicReplace,
  createPrivateDirectory,
  createPrivateFileSync,
  hostAdapterFor,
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
