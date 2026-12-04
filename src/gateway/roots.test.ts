import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { hostPlatform, lockPrivateState, privateDirectory } from "../platform/index.js";
import { rootsControl } from "./roots.js";
import { gatewayRoot } from "./server.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-roots-")));
  directories.push(directory);
  const env = { HOME: directory, XDG_STATE_HOME: join(directory, "state") };
  return { directory, env, root: gatewayRoot(env) };
}

it("lists default HOME without writing, then adds and removes roots with 0600 settings while preserving pairing/webServerEnabled", async () => {
  const { directory, env, root } = await fixture();
  const extra = join(directory, "srv-repos");
  await mkdir(extra);

  const initial = await rootsControl(env, { action: "list" });
  expect(initial).toEqual({
    roots: [directory],
    items: [{ path: directory, canonical: directory, available: true }],
    live: false,
  });

  // Seed existing settings.json with requirePairing & webServerEnabled (no roots key yet).
  await privateDirectory(root);
  await writeFile(
    join(root, "settings.json"),
    JSON.stringify({ requirePairing: true, webServerEnabled: true }),
    { mode: 0o600 },
  );

  // Adding a root preserves default HOME plus requirePairing/webServerEnabled and writes mode 0600.
  const added = await rootsControl(env, { action: "add", path: extra });
  expect(added.roots).toEqual([directory, extra]);
  expect(added.live).toBe(false);
  // Windows keeps access in lists, not mode bits: there the host port judges the same privacy.
  const settingsStat = await lstat(join(root, "settings.json"));
  if (hostPlatform().permissionModes) expect(settingsStat.mode & 0o777).toBe(0o600);
  else expect(hostPlatform().ownerOnly(join(root, "settings.json"), settingsStat)).toBe(true);
  expect(JSON.parse(await readFile(join(root, "settings.json"), "utf8"))).toEqual({
    requirePairing: true,
    webServerEnabled: true,
    roots: [directory, extra],
  });

  // Removing extra succeeds; removing the final remaining root is rejected.
  const removed = await rootsControl(env, { action: "remove", path: extra });
  expect(removed.roots).toEqual([directory]);
  await expect(rootsControl(env, { action: "remove", path: directory })).rejects.toThrow(
    "At least one workspace root",
  );
});

it("refuses offline mutation while a live gateway holds the private state lock", async () => {
  const { directory, env, root } = await fixture();
  await privateDirectory(root);
  const release = await lockPrivateState(root);
  try {
    await expect(
      rootsControl(env, { action: "add", path: join(directory, "other") }),
    ).rejects.toThrow("already running");
  } finally {
    await release();
  }
});
