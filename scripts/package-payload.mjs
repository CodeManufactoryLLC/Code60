import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolveCommand } from "../dist/platform/index.js";
import { sha256 } from "./distribution/acquire.mjs";
import { writeArchive } from "./distribution/archive.mjs";
import { runCommand } from "./distribution/command.mjs";
import { descriptor, limits, nodeRange, platform } from "./distribution/descriptor.mjs";
import {
  backendImports,
  checkoutNotices,
  inventory,
  inventoryDirectories,
  lockedRuntimePackages,
  notices,
  pruneNative,
  pruneToRuntime,
  runtimeInstall,
} from "./distribution/policy.mjs";

const execute = promisify(execFile);

/**
 * Runs one step of the build and says how long it took. The build is minutes long and otherwise
 * silent, so the log is the only record of where the time goes.
 */
async function timed(step, work) {
  const started = performance.now();
  try {
    return await work();
  } finally {
    console.log(
      `Payload step: ${step} took ${((performance.now() - started) / 1000).toFixed(1)} s`,
    );
  }
}
export async function packagePayload(root, { signal } = {}) {
  const target = platform();
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  if (lock.version !== manifest.version || lock.packages[""].version !== manifest.version)
    throw new Error("Package/lockfile version mismatch");
  const commit = (await execute("git", ["rev-parse", "HEAD"], { cwd: root, signal })).stdout.trim();
  const dirty = Boolean(
    (
      await execute("git", ["status", "--porcelain", "--untracked-files=normal"], {
        cwd: root,
        signal,
      })
    ).stdout.trim(),
  );
  const temporary = await mkdtemp(join(tmpdir(), "code60-payload-build-"));
  const application = join(temporary, "application");
  const output = join(root, "release/payloads");
  try {
    await mkdir(application);
    const home = join(temporary, "home");
    await mkdir(home);
    // An empty user configuration, so no setting of the builder's own leaks into the payload.
    const userConfig = join(home, "empty-user-npmrc");
    await writeFile(userConfig, "");
    const env = {
      PATH: process.env.PATH,
      // Windows needs its system folder to run npm's Node and resolve its command shim.
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      ...(process.env.PATHEXT ? { PATHEXT: process.env.PATHEXT } : {}),
      HOME: home,
      USERPROFILE: home,
      TMPDIR: temporary,
      TEMP: temporary,
      TMP: temporary,
      NPM_CONFIG_USERCONFIG: userConfig,
      NPM_CONFIG_GLOBALCONFIG: join(home, "empty-global-npmrc"),
      // The builder's own npm cache when there is one (npm run names it). It is content-addressed
      // and every package is checked against the lockfile's integrity hashes, so reusing it changes
      // only how long the install takes, never what is installed.
      NPM_CONFIG_CACHE: process.env.npm_config_cache || join(home, "npm-cache"),
      NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
    };
    // Only what the backend loads is installed. The interface's libraries are already compiled
    // into dist/renderer; installing them as well wrote three files in four only to delete them,
    // which on Windows was most of this build.
    const loaded = lockedRuntimePackages(lock, await backendImports(join(root, "dist")));
    if (loaded.size === 0)
      throw new Error("The backend imports no locked package; refusing to build");
    const slim = runtimeInstall(manifest, lock, loaded);
    await writeFile(
      join(application, "package.json"),
      `${JSON.stringify(slim.manifest, null, 2)}\n`,
    );
    await writeFile(
      join(application, "package-lock.json"),
      `${JSON.stringify(slim.lock, null, 2)}\n`,
    );
    // npm is a command shim on Windows; resolveCommand runs its script on Node, without a shell.
    const npm = async (args) => resolveCommand(["npm", ...args], env);
    const install = await npm(["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"]);
    const INSTALL_BUDGET_MS = 20 * 60_000;
    await timed("install production dependencies", () =>
      execute(install.file, install.args, {
        cwd: application,
        signal,
        env,
        // A full production install; Windows, which scans every new file, needs the most time.
        timeout: INSTALL_BUDGET_MS,
        maxBuffer: 8 * 1024 ** 2,
      }),
    ).catch((error) => {
      if (error.killed && !signal?.aborted)
        throw new Error(
          `The payload's npm ci did not finish within ${INSTALL_BUDGET_MS / 60_000} minutes`,
        );
      throw error;
    });
    // The payload carries the project's own manifest and lockfile, as it always has.
    for (const name of ["package.json", "package-lock.json"])
      await cp(join(root, name), join(application, name));
    await timed("copy the application and models", async () => {
      for (const name of [
        "dist",
        "models",
        "mcp.default.json",
        "LICENSE",
        "NOTICE",
        "TRADEMARKS.md",
      ])
        await cp(join(root, name), join(application, name), {
          recursive: true,
          // The Laya decision model (1.7 GB) is for source checkouts only.
          filter: (source) => !source.startsWith(join(root, "models", "desplega")),
        });
    });
    // Notices come from the packages just installed, and for the interface's libraries from the
    // checkout's install, each held to the version the lockfile pins.
    await rm(join(application, "dist/licenses/dependencies"), { recursive: true, force: true });
    await timed("remove other platforms' native files", () =>
      pruneNative(join(application, "node_modules"), process.platform, process.arch),
    );
    await timed("collect licence notices", async () => {
      const output = join(application, "dist/licenses/dependencies");
      await notices(join(application, "node_modules"), output);
      const read = await checkoutNotices(join(root, "node_modules"), lock, loaded, output);
      console.log(`Read the notices of ${read} interface packages from the checkout`);
    });
    // The whole production tree, as the lockfile pins it: more than is installed here.
    const list = await npm(["ls", "--omit=dev", "--all", "--json", "--package-lock-only"]);
    const { stdout } = await timed("list production dependencies", () =>
      execute(list.file, list.args, {
        cwd: application,
        signal,
        env,
        timeout: 30_000,
        maxBuffer: 8 * 1024 ** 2,
      }),
    );
    const dependencies = JSON.parse(stdout);
    delete dependencies.path;
    await writeFile(
      join(application, "production-dependencies.json"),
      `${JSON.stringify(dependencies, null, 2)}\n`,
    );
    // The install already holds only what the backend loads; this removes what is left that it
    // never reads. The probe below then runs against exactly the tree that ships.
    const pruned = await timed("remove what the backend does not load", () =>
      pruneToRuntime(application),
    );
    console.log(
      `Kept ${pruned.kept} runtime packages; removed ${pruned.packages} packages and ${pruned.files} build-only files`,
    );
    await timed("load the native modules", () =>
      execute(
        process.execPath,
        [join(root, "scripts/distribution/probe-native.mjs"), application],
        {
          cwd: temporary,
          env,
          signal,
          timeout: 120_000,
          maxBuffer: 2 * 1024 ** 2,
        },
      ),
    );
    const runtime = { node: nodeRange, libc: process.platform === "linux" ? "glibc" : null };
    const metadata = {
      schemaVersion: 1,
      version: manifest.version,
      commit,
      dirty,
      os: process.platform,
      arch: process.arch,
      runtime,
      builtWithNode: process.version,
      lockfileSha256: await sha256(join(application, "package-lock.json")),
      files: await timed("inventory the payload", () => inventory(application)),
      directories: await inventoryDirectories(application),
    };
    await writeFile(join(application, "payload.json"), `${JSON.stringify(metadata, null, 2)}\n`);
    const name = `code60-${manifest.version}-${target}.tar.gz`;
    const archive = join(temporary, name);
    await timed("write the archive", () => writeArchive(application, archive, { signal }));
    const size = (await stat(archive)).size;
    if (size > limits.download) throw new Error("Built payload exceeds archive size limit");
    const value = descriptor({
      schemaVersion: 1,
      version: manifest.version,
      commit,
      dirty,
      os: process.platform,
      arch: process.arch,
      runtime,
      archive: {
        name,
        size,
        sha256: await sha256(archive),
        url: `https://github.com/CodeManufactoryLLC/Code60/releases/download/v${manifest.version}/${name}`,
      },
    });
    await mkdir(output, { recursive: true });
    // Copy before rename: temporary and checkout may reside on different filesystems.
    await cp(archive, join(output, `${name}.staging`));
    await rename(join(output, `${name}.staging`), join(output, name));
    await writeFile(join(output, `${target}.json`), `${JSON.stringify(value, null, 2)}\n`);
    console.log(`Payload built: ${join(output, name)} (${size} bytes, ${value.archive.sha256})`);
    return value;
  } finally {
    await timed("remove the build folder", () => rm(temporary, { recursive: true, force: true }));
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommand(async (signal) => {
    if (process.argv.length !== 2)
      throw new Error("Use npm run package:payload (executing platform only)");
    await packagePayload(fileURLToPath(new URL("..", import.meta.url)), { signal });
  });
}
