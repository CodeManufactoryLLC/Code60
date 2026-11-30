import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ensureDependencies,
  installKey,
  needsInstall,
  STAMP,
} from "../scripts/ensure-dependencies.mjs";

const runtime = { node: "v24.22.0", platform: "linux", arch: "x64" };
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function project(lockfile = "{}") {
  const root = await mkdtemp(join(tmpdir(), "code60-ensure-deps-"));
  roots.push(root);
  await writeFile(join(root, "package-lock.json"), lockfile);
  return root;
}
async function fakeInstall(root) {
  await mkdir(join(root, "node_modules"), { recursive: true });
  await writeFile(join(root, "node_modules/.package-lock.json"), "{}");
}

describe("installKey and needsInstall", () => {
  const base = { lockfile: Buffer.from("a"), ...runtime };
  it("changes with the lockfile, Node version, and platform", () => {
    const key = installKey(base);
    expect(installKey(base)).toBe(key);
    expect(installKey({ ...base, lockfile: Buffer.from("b") })).not.toBe(key);
    expect(installKey({ ...base, node: "v24.23.0" })).not.toBe(key);
    expect(installKey({ ...base, platform: "darwin" })).not.toBe(key);
    expect(installKey({ ...base, arch: "arm64" })).not.toBe(key);
  });
  it("reinstalls unless modules exist and the stamp matches", () => {
    expect(needsInstall({ key: "k", stamp: "k", hasModules: true })).toBe(false);
    expect(needsInstall({ key: "k", stamp: "k", hasModules: false })).toBe(true);
    expect(needsInstall({ key: "k", stamp: "old", hasModules: true })).toBe(true);
    expect(needsInstall({ key: "k", stamp: "", hasModules: true })).toBe(true);
    expect(needsInstall({ key: "k", stamp: "k", hasModules: true, force: true })).toBe(true);
  });
});

describe("ensureDependencies", () => {
  it("installs on first start, then skips while the lockfile is unchanged", async () => {
    const root = await project();
    const install = vi.fn(fakeInstall);
    const log = vi.fn();
    expect(await ensureDependencies(root, { install, log, runtime })).toBe(true);
    expect(await ensureDependencies(root, { install, log, runtime })).toBe(false);
    expect(install).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("skipping npm ci"));
  });

  it("reinstalls when the lockfile, Node version, or force flag changes", async () => {
    const root = await project("one");
    const install = vi.fn(fakeInstall);
    const options = { install, log: vi.fn(), runtime };
    await ensureDependencies(root, options);
    await writeFile(join(root, "package-lock.json"), "two");
    expect(await ensureDependencies(root, options)).toBe(true);
    expect(
      await ensureDependencies(root, { ...options, runtime: { ...runtime, node: "v25.0.0" } }),
    ).toBe(true);
    expect(
      await ensureDependencies(root, {
        ...options,
        runtime: { ...runtime, node: "v25.0.0" },
        force: true,
      }),
    ).toBe(true);
    expect(install).toHaveBeenCalledTimes(4);
  });

  it("reinstalls when the dependency volume was wiped even though a stamp exists", async () => {
    const root = await project();
    const install = vi.fn(fakeInstall);
    const options = { install, log: vi.fn(), runtime };
    await ensureDependencies(root, options);
    await rm(join(root, "node_modules/.package-lock.json"));
    expect(await ensureDependencies(root, options)).toBe(true);
  });

  it("never leaves a stamp behind a failed or interrupted install", async () => {
    const root = await project();
    const options = { log: vi.fn(), runtime };
    await ensureDependencies(root, { ...options, install: fakeInstall });
    await writeFile(join(root, "package-lock.json"), "changed");
    await expect(
      ensureDependencies(root, {
        ...options,
        install: async () => {
          throw new Error("npm ci failed");
        },
      }),
    ).rejects.toThrow("npm ci failed");
    await expect(readFile(join(root, STAMP), "utf8")).rejects.toThrow();
    const install = vi.fn(fakeInstall);
    expect(await ensureDependencies(root, { ...options, install })).toBe(true);
    expect(install).toHaveBeenCalledTimes(1);
  });
});
