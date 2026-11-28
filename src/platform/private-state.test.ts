import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { lockPrivateState, privateDirectory, readPrivateJson, writePrivateJson } from "./index.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "code60 operation lock ")));
  roots.push(parent);
  return join(parent, "operation");
}
it("fails promptly on any existing non-reclaiming operation lock and leaves stale evidence intact", async () => {
  const root = await fixture();
  await privateDirectory(root);
  const lock = join(root, ".writer");
  await mkdir(lock, { mode: 0o700 });
  const name = "owner-1000000000-00000000-0000-4000-8000-000000000001";
  await writeFile(join(lock, name), "", { mode: 0o600 });
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(lock);
  expect(await readdir(lock)).toEqual([name]);
  expect(await readFile(join(lock, name), "utf8")).toBe("");
  const release = await lockPrivateState(root);
  await release();
  await release();
  await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
});
it.each(["owner", "directory", "extra-file"] as const)(
  "refuses to release a changed %s identity without removing evidence",
  async (change) => {
    const root = await fixture();
    const release = await lockPrivateState(root, { reclaimStale: false });
    const lock = join(root, ".writer");
    const [name] = await readdir(lock);
    expect(name).toBeTruthy();
    if (change === "directory") {
      await rename(lock, join(root, "original"));
      await mkdir(lock, { mode: 0o700 });
      await writeFile(join(lock, name as string), "", { mode: 0o600 });
    } else if (change === "owner") {
      await rename(join(lock, name as string), join(root, "original-owner"));
      await writeFile(join(lock, name as string), "", { mode: 0o600 });
    } else await writeFile(join(lock, "outside"), "preserve", { mode: 0o600 });
    await expect(release()).rejects.toThrow("ownership changed");
    expect(await readdir(lock)).toContain(name);
  },
);
it("does not allow concurrent callers to release another operation's lock", async () => {
  const root = await fixture();
  const first = await lockPrivateState(root, { reclaimStale: false });
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(
    "No lock was reclaimed",
  );
  await first();
  const second = await lockPrivateState(root, { reclaimStale: false });
  await first();
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(
    "No lock was reclaimed",
  );
  await second();
});
it("reclaims an orphaned empty .writer directory after the grace window while still failing closed for unknown files or non-reclaiming mode", async () => {
  const root = await fixture();
  await privateDirectory(root);
  const lock = join(root, ".writer");
  await mkdir(lock, { mode: 0o700 });
  // Non-reclaiming mode must never touch an empty lock directory.
  await expect(lockPrivateState(root, { reclaimStale: false })).rejects.toThrow(
    "No lock was reclaimed",
  );
  // Reclaiming mode recovers an empty lock left by a crash between mkdir and owner creation.
  const release = await lockPrivateState(root);
  const entries = await readdir(lock);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatch(/^owner-\d+-/);
  await release();
  await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
  // Follow-up lock acquisition succeeds cleanly after recovery.
  const followUp = await lockPrivateState(root);
  await followUp();
  // Unknown non-owner files inside .writer still fail closed.
  await mkdir(lock, { mode: 0o700 });
  await writeFile(join(lock, "stranger"), "keep", { mode: 0o600 });
  await expect(lockPrivateState(root)).rejects.toThrow(
    "Service writer ownership cannot be verified",
  );
  expect(await readdir(lock)).toEqual(["stranger"]);
});
it("writes private JSON atomically with 0600 permissions and rejects symlinked parent directories", async () => {
  const root = await fixture();
  await privateDirectory(root);
  const file = join(root, "state.json");
  await writePrivateJson(file, { version: 1 }, undefined, 4096);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await readPrivateJson(file, 4096)).toEqual({ version: 1 });
  await writePrivateJson(file, { version: 2 }, { version: 1 }, 4096);
  expect(await readPrivateJson(file, 4096)).toEqual({ version: 2 });
  const linkDir = join(root, "..", "symlink-dir");
  await symlink(root, linkDir);
  await expect(
    writePrivateJson(join(linkDir, "state.json"), { version: 3 }, { version: 2 }, 4096),
  ).rejects.toThrow("Unsafe private storage");
});
