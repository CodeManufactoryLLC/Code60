import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Written inside node_modules, so wiping the dependency volume also invalidates it. */
export const STAMP = "node_modules/.code60-install-key";
/** npm rewrites this file whenever it changes the installed tree (install, prune, uninstall). */
const HIDDEN_LOCKFILE = "node_modules/.package-lock.json";

const sha256 = (...parts) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
};

/** Identity of the inputs: lockfile, manifest, and what npm builds native modules against. */
export function installKey({ lockfile, manifest, node, platform, arch }) {
  return sha256(`${node}\n${platform}\n${arch}\n`, sha256(lockfile), sha256(manifest));
}

/** Identity of the installed tree, from npm's hidden lockfile; null when there is none. */
export function treeKey(hiddenLockfile) {
  return hiddenLockfile ? sha256(hiddenLockfile) : null;
}

/** Pure decision: reinstall unless inputs and installed tree both match the last good install. */
export function needsInstall({ key, tree, stamp, force = false }) {
  return force || tree === null || stamp?.key !== key || stamp?.tree !== tree;
}

const read = (path) => readFile(path).catch(() => null);

function parseStamp(bytes) {
  const [key, tree] = (bytes?.toString("utf8") ?? "").trim().split("\n");
  return key && tree ? { key, tree } : null;
}

/**
 * Run `npm ci` only when the lockfile, manifest, Node version, or platform changed, or npm changed
 * the installed tree (for example `npm prune`), since the last successful install. The stamp is
 * removed before installing, so an interrupted install is never mistaken for a complete one.
 */
export async function ensureDependencies(root, force = false) {
  const key = installKey({
    lockfile: await readFile(join(root, "package-lock.json")),
    manifest: await readFile(join(root, "package.json")),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  });
  const stampFile = join(root, STAMP);
  const stamp = parseStamp(await read(stampFile));
  const tree = treeKey(await read(join(root, HIDDEN_LOCKFILE)));
  if (!needsInstall({ key, tree, stamp, force })) {
    console.log(
      "Dependencies match package.json and package-lock.json; skipping npm ci (CODE60_FORCE_INSTALL=1 forces it).",
    );
    return;
  }
  console.log("Installing dependencies with npm ci…");
  await rm(stampFile, { force: true });
  await install(root);
  const installed = treeKey(await read(join(root, HIDDEN_LOCKFILE)));
  if (installed === null)
    throw new Error("npm ci finished without writing node_modules/.package-lock.json");
  await writeFile(stampFile, `${key}\n${installed}\n`);
}

function install(root) {
  return new Promise((resolveInstall, reject) => {
    const options = { cwd: root, stdio: "inherit" };
    // npm is a command script on Windows, which only a shell can start; the command is fixed.
    const child =
      process.platform === "win32"
        ? spawn("npm ci", { ...options, shell: true })
        : spawn("npm", ["ci"], options);
    child.on("error", reject);
    child.on("exit", (code, signal) =>
      code === 0 ? resolveInstall() : reject(new Error(`npm ci failed (${signal ?? code})`)),
    );
  });
}

// ESM canonicalizes symlinked paths (including macOS /var); argv does not.
const invoked = process.argv[1]
  ? await realpath(resolve(process.argv[1])).catch(() => undefined)
  : undefined;
if (invoked && invoked === (await realpath(fileURLToPath(import.meta.url)))) {
  try {
    const force = process.env.CODE60_FORCE_INSTALL === "1" || process.argv.includes("--force");
    await ensureDependencies(resolve(fileURLToPath(new URL("..", import.meta.url))), force);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Dependency installation failed.");
    process.exitCode = 1;
  }
}
