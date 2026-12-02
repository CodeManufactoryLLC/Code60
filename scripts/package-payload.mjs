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
  inventory,
  inventoryDirectories,
  notices,
  pruneNative,
  pruneToRuntime,
} from "./distribution/policy.mjs";

const execute = promisify(execFile);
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
    for (const name of ["package.json", "package-lock.json"])
      await cp(join(root, name), join(application, name));
    // npm is a command shim on Windows; resolveCommand runs its script on Node, without a shell.
    const npm = async (args) => resolveCommand(["npm", ...args], env);
    const install = await npm(["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"]);
    const INSTALL_BUDGET_MS = 20 * 60_000;
    await execute(install.file, install.args, {
      cwd: application,
      signal,
      env,
      // A full production install; Windows, which scans every new file, needs the most time.
      timeout: INSTALL_BUDGET_MS,
      maxBuffer: 8 * 1024 ** 2,
    }).catch((error) => {
      if (error.killed && !signal?.aborted)
        throw new Error(
          `The payload's npm ci did not finish within ${INSTALL_BUDGET_MS / 60_000} minutes`,
        );
      throw error;
    });
    for (const name of ["dist", "models", "mcp.default.json", "LICENSE", "NOTICE", "TRADEMARKS.md"])
      await cp(join(root, name), join(application, name), { recursive: true });
    // Fresh target dependencies are the notice source, never the host's tree.
    await rm(join(application, "dist/licenses/dependencies"), { recursive: true, force: true });
    await pruneNative(join(application, "node_modules"), process.platform, process.arch);
    await notices(
      join(application, "node_modules"),
      join(application, "dist/licenses/dependencies"),
    );
    const list = await npm(["ls", "--omit=dev", "--all", "--json"]);
    const { stdout } = await execute(list.file, list.args, {
      cwd: application,
      signal,
      env,
      timeout: 30_000,
      maxBuffer: 8 * 1024 ** 2,
    });
    const dependencies = JSON.parse(stdout);
    delete dependencies.path;
    await writeFile(
      join(application, "production-dependencies.json"),
      `${JSON.stringify(dependencies, null, 2)}\n`,
    );
    // The dependency list above records the whole install; what ships is what the backend loads.
    // The probe below then runs against exactly the tree that ships.
    const pruned = await pruneToRuntime(application);
    console.log(
      `Kept ${pruned.kept} runtime packages; removed ${pruned.packages} packages and ${pruned.files} build-only files`,
    );
    await execute(
      process.execPath,
      [join(root, "scripts/distribution/probe-native.mjs"), application],
      { cwd: temporary, env, signal, timeout: 120_000, maxBuffer: 2 * 1024 ** 2 },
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
      files: await inventory(application),
      directories: await inventoryDirectories(application),
    };
    await writeFile(join(application, "payload.json"), `${JSON.stringify(metadata, null, 2)}\n`);
    const name = `code60-${manifest.version}-${target}.tar.gz`;
    const archive = join(temporary, name);
    await writeArchive(application, archive, { signal });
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
    await rm(temporary, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommand(async (signal) => {
    if (process.argv.length !== 2)
      throw new Error("Use npm run package:payload (executing platform only)");
    await packagePayload(fileURLToPath(new URL("..", import.meta.url)), { signal });
  });
}
