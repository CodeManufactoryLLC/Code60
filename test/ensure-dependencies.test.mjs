import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { installKey, needsInstall, STAMP, treeKey } from "../scripts/ensure-dependencies.mjs";

const run = promisify(execFile);
// npm is a command script on Windows, which only a shell can start; the arguments are fixed.
const npm = (args, options) =>
  process.platform === "win32"
    ? run(["npm", ...args].join(" "), { ...options, shell: true })
    : run("npm", args, options);
const NPM_TEST_TIMEOUT_MS = 90_000;
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const manifest = (extra = {}) => ({
  name: "fixture",
  version: "1.0.0",
  private: true,
  dependencies: { "code60-fixture-dep": "file:./fixture-dep" },
  devDependencies: { "code60-fixture-dev": "file:./fixture-dev" },
  ...extra,
});

/** A project whose dependencies are local packages, so real npm ci works with no network. */
async function project() {
  const root = await mkdtemp(join(tmpdir(), "code60-ensure-deps-"));
  roots.push(root);
  const env = {
    ...process.env,
    npm_config_offline: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_cache: join(root, ".npm-cache"),
    CODE60_FORCE_INSTALL: "",
  };
  for (const name of ["fixture-dep", "fixture-dev"]) {
    await mkdir(join(root, name));
    await writeFile(
      join(root, name, "package.json"),
      JSON.stringify({ name: `code60-${name}`, version: "1.0.0", main: "index.js" }),
    );
    await writeFile(join(root, name, "index.js"), `module.exports = "${name} loaded";\n`);
  }
  await mkdir(join(root, "scripts"));
  await writeFile(
    join(root, "scripts", "ensure-dependencies.mjs"),
    await readFile(new URL("../scripts/ensure-dependencies.mjs", import.meta.url), "utf8"),
  );
  await writeFile(join(root, "package.json"), JSON.stringify(manifest()));
  await npm(["install", "--ignore-scripts"], { cwd: root, env });
  await rm(join(root, "node_modules"), { recursive: true, force: true });
  const command = (args = [], extraEnv = {}) =>
    run(process.execPath, [join(root, "scripts", "ensure-dependencies.mjs"), ...args], {
      cwd: root,
      env: { ...env, ...extraEnv },
      timeout: NPM_TEST_TIMEOUT_MS,
    }).then(
      (result) => ({ code: 0, ...result }),
      (error) => error,
    );
  const load = (name) =>
    run(process.execPath, ["-e", `process.stdout.write(require("${name}"))`], { cwd: root }).then(
      ({ stdout }) => stdout,
      () => null,
    );
  const exists = (path) =>
    access(join(root, path)).then(
      () => true,
      () => false,
    );
  return { root, env, command, load, exists };
}
const dropMarker = (root) =>
  writeFile(join(root, "node_modules", ".marker"), "installed by a previous run");

describe("ensure-dependencies command (real npm, offline)", () => {
  it(
    "installs on first start, loads the dependency, then skips while nothing changed",
    async () => {
      const p = await project();
      const first = await p.command();
      expect(first.code).toBe(0);
      expect(first.stdout).toContain("Installing dependencies");
      expect(await p.load("code60-fixture-dep")).toBe("fixture-dep loaded");
      await dropMarker(p.root);
      const second = await p.command();
      expect(second.code).toBe(0);
      expect(second.stdout).toContain("skipping npm ci");
      expect(await p.exists("node_modules/.marker")).toBe(true);
    },
    NPM_TEST_TIMEOUT_MS,
  );

  it(
    "reinstalls when the lockfile or the manifest changes",
    async () => {
      const p = await project();
      await p.command();
      await dropMarker(p.root);
      await writeFile(
        join(p.root, "package.json"),
        JSON.stringify(manifest({ description: "changed" })),
      );
      expect((await p.command()).stdout).toContain("Installing dependencies");
      expect(await p.exists("node_modules/.marker")).toBe(false);
      await dropMarker(p.root);
      const lock = JSON.parse(await readFile(join(p.root, "package-lock.json"), "utf8"));
      await writeFile(join(p.root, "package-lock.json"), `${JSON.stringify(lock, null, 4)}\n`);
      expect((await p.command()).stdout).toContain("Installing dependencies");
    },
    NPM_TEST_TIMEOUT_MS,
  );

  it(
    "surfaces a manifest and lockfile mismatch instead of reusing stale modules, then recovers",
    async () => {
      const p = await project();
      await p.command();
      const good = await readFile(join(p.root, "package.json"), "utf8");
      await writeFile(
        join(p.root, "package.json"),
        JSON.stringify(
          manifest({
            dependencies: {
              "code60-fixture-dep": "file:./fixture-dep",
              extra: "file:./fixture-dep",
            },
          }),
        ),
      );
      const failed = await p.command();
      expect(failed.code).toBe(1);
      expect(await p.exists(STAMP)).toBe(false);
      // Fix the manifest and retry with the real installer: dependencies load and later runs skip.
      await writeFile(join(p.root, "package.json"), good);
      const recovered = await p.command();
      expect(recovered.code).toBe(0);
      expect(await p.load("code60-fixture-dep")).toBe("fixture-dep loaded");
      expect((await p.command()).stdout).toContain("skipping npm ci");
    },
    NPM_TEST_TIMEOUT_MS,
  );

  it(
    "restores development dependencies after npm prune changed the installed tree",
    async () => {
      const p = await project();
      await p.command();
      expect(await p.load("code60-fixture-dev")).toBe("fixture-dev loaded");
      await npm(["prune", "--omit=dev"], { cwd: p.root, env: p.env });
      expect(await p.load("code60-fixture-dev")).toBeNull();
      expect((await p.command()).stdout).toContain("Installing dependencies");
      expect(await p.load("code60-fixture-dev")).toBe("fixture-dev loaded");
    },
    NPM_TEST_TIMEOUT_MS,
  );

  it(
    "reinstalls when the dependency volume was wiped",
    async () => {
      const p = await project();
      await p.command();
      await rm(join(p.root, "node_modules"), { recursive: true, force: true });
      expect((await p.command()).stdout).toContain("Installing dependencies");
      expect(await p.load("code60-fixture-dep")).toBe("fixture-dep loaded");
    },
    NPM_TEST_TIMEOUT_MS,
  );

  it(
    "honors CODE60_FORCE_INSTALL=1 and --force on a warm cache",
    async () => {
      const p = await project();
      await p.command();
      for (const [args, env] of [
        [[], { CODE60_FORCE_INSTALL: "1" }],
        [["--force"], {}],
      ]) {
        await dropMarker(p.root);
        expect((await p.command(args, env)).stdout).toContain("Installing dependencies");
        expect(await p.exists("node_modules/.marker")).toBe(false);
      }
    },
    NPM_TEST_TIMEOUT_MS,
  );
});

describe("install identity", () => {
  const base = {
    lockfile: Buffer.from("l"),
    manifest: Buffer.from("m"),
    node: "v24.22.0",
    platform: "linux",
    arch: "x64",
  };

  it("changes with the lockfile, manifest, Node version, platform and architecture", () => {
    const key = installKey(base);
    expect(installKey(base)).toBe(key);
    for (const change of [
      { lockfile: Buffer.from("l2") },
      { manifest: Buffer.from("m2") },
      { node: "v24.23.0" },
      { platform: "darwin" },
      { arch: "arm64" },
    ])
      expect(installKey({ ...base, ...change })).not.toBe(key);
    expect(treeKey(null)).toBeNull();
    expect(treeKey(Buffer.from("t"))).not.toBe(treeKey(Buffer.from("u")));
  });

  it("skips only when inputs and the installed tree both match the last good install", () => {
    const stamp = { key: "k", tree: "t" };
    expect(needsInstall({ key: "k", tree: "t", stamp })).toBe(false);
    expect(needsInstall({ key: "k", tree: "t", stamp, force: true })).toBe(true);
    expect(needsInstall({ key: "k2", tree: "t", stamp })).toBe(true);
    expect(needsInstall({ key: "k", tree: "t2", stamp })).toBe(true);
    expect(needsInstall({ key: "k", tree: null, stamp })).toBe(true);
    expect(needsInstall({ key: "k", tree: "t", stamp: null })).toBe(true);
  });
});
