import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Written inside node_modules, so wiping the dependency volume also invalidates it. */
export const STAMP = "node_modules/.code60-install-key";

/** Identity of an install: the lockfile plus what npm builds native modules against. */
export function installKey({ lockfile, node, platform, arch }) {
  return createHash("sha256")
    .update(`${node}\n${platform}\n${arch}\n`)
    .update(lockfile)
    .digest("hex");
}

/** Pure decision: reinstall unless modules exist and the stamp matches the current key. */
export function needsInstall({ key, stamp, hasModules, force = false }) {
  return force || !hasModules || stamp !== key;
}

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * Run `npm ci` only when the lockfile, Node version, or platform changed since the last
 * successful install. The stamp is removed before installing, so an interrupted install can never
 * be mistaken for a complete one.
 */
export async function ensureDependencies(root, options = {}) {
  const {
    install = defaultInstall,
    log = (message) => process.stdout.write(`${message}\n`),
    force = process.env.CODE60_FORCE_INSTALL === "1",
    runtime = { node: process.version, platform: process.platform, arch: process.arch },
  } = options;
  const key = installKey({ lockfile: await readFile(join(root, "package-lock.json")), ...runtime });
  const stampFile = join(root, STAMP);
  const stamp = await readFile(stampFile, "utf8").then(
    (text) => text.trim(),
    () => "",
  );
  const hasModules = await exists(join(root, "node_modules/.package-lock.json"));
  if (!needsInstall({ key, stamp, hasModules, force })) {
    log(
      "Dependencies match package-lock.json; skipping npm ci (CODE60_FORCE_INSTALL=1 forces it).",
    );
    return false;
  }
  log("Installing dependencies with npm ci…");
  await rm(stampFile, { force: true });
  await install(root);
  await writeFile(stampFile, `${key}\n`);
  return true;
}

function defaultInstall(root) {
  return new Promise((resolveInstall, reject) => {
    const child = spawn("npm", ["ci"], { cwd: root, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) =>
      code === 0 ? resolveInstall() : reject(new Error(`npm ci failed (${signal ?? code})`)),
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await ensureDependencies(resolve(fileURLToPath(new URL("..", import.meta.url))));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Dependency installation failed.");
    process.exitCode = 1;
  }
}
