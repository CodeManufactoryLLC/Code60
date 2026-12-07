import { randomBytes } from "node:crypto";
import { mkdir, readdir, realpath, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createPrivateDirectory, lockPrivateState, privateDirectory } from "./index.js";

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

// Pass-through wrappers only: every call still reaches the real filesystem. They let a test
// hold one lockPrivateState call between two of its filesystem calls, which is the scheduling
// the counterexamples in architecture/tla/WriterLock.tla depend on.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rmdir: vi.fn(actual.rmdir), writeFile: vi.fn(actual.writeFile) };
});

const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const roots: string[] = [];
afterEach(async () => {
  vi.mocked(rmdir).mockImplementation(actual.rmdir);
  vi.mocked(writeFile).mockImplementation(actual.writeFile);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  // Private, as the lock requires of the directory holding its root, on Windows too.
  const parent = await privateTemporaryDirectory("c60-rc-");
  roots.push(parent);
  const root = join(parent, "gw");
  await privateDirectory(root);
  return { root, lock: join(root, ".writer") };
}

/** Blocks the first matching call until opened; later calls pass straight through. */
function gate() {
  let reach = () => {};
  let open = () => {};
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let used = false;
  return {
    reached,
    open,
    async pass() {
      if (used) return;
      used = true;
      reach();
      await opened;
    },
  };
}

function holdFirstOwnerWrite(lock: string) {
  const held = gate();
  vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
    if (typeof path === "string" && path.startsWith(join(lock, "owner-"))) await held.pass();
    return actual.writeFile(path, data, options);
  });
  return held;
}

function holdFirstLockRemoval(lock: string) {
  const held = gate();
  vi.mocked(rmdir).mockImplementation(async (path, options) => {
    if (path === lock) await held.pass();
    return actual.rmdir(path, options);
  });
  return held;
}

async function expectSoleHolder(root: string, lock: string, release: () => Promise<void>) {
  const entries = await readdir(lock);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatch(/^owner-\d+-/);
  // The surviving holder still excludes others, releases cleanly, and the lock stays usable.
  await expect(lockPrivateState(root)).rejects.toThrow("Service is already running");
  await release();
  await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
  const followUp = await lockPrivateState(root);
  await followUp();
}

it("backs off when a writer stalls past the grace window and a second writer reclaims its empty lock directory", async () => {
  const { root, lock } = await fixture();
  const ownerWrite = holdFirstOwnerWrite(lock);

  // The slow writer has created .writer and is stalled before writing its owner file.
  const slow = lockPrivateState(root);
  const slowOutcome = slow.then(
    () => "held",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  await ownerWrite.reached;
  const past = new Date(Date.now() - 60_000);
  await utimes(lock, past, past);

  // A second writer sees an old empty directory, replaces it and takes the lock.
  const release = await lockPrivateState(root);

  // The slow writer resumes and writes into the second writer's directory.
  ownerWrite.open();
  expect(await slowOutcome).toBe("Service is already running");
  await expectSoleHolder(root, lock, release);
});

it("backs off when two writers reclaim the same orphaned empty lock directory and one removes the other's fresh directory", async () => {
  const { root, lock } = await fixture();
  // A crash between mkdir and the owner write left an empty directory behind.
  await mkdir(lock, { mode: 0o700 });
  const past = new Date(Date.now() - 60_000);
  await utimes(lock, past, past);
  const removal = holdFirstLockRemoval(lock);
  const ownerWrite = holdFirstOwnerWrite(lock);

  // The first writer has rechecked the orphan and is about to remove it by path.
  const first = lockPrivateState(root);
  await removal.reached;

  // The second writer removes the orphan, creates a fresh directory and stalls before its
  // owner write.
  const second = lockPrivateState(root);
  const secondOutcome = second.then(
    () => "held",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  await ownerWrite.reached;

  // The first writer's removal now deletes the second writer's fresh directory; it creates
  // another one and takes the lock.
  removal.open();
  const release = await first;

  // The second writer resumes and writes into the first writer's directory.
  ownerWrite.open();
  expect(await secondOutcome).toBe("Service is already running");
  await expectSoleHolder(root, lock, release);
});
