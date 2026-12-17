import { cp, lstat, mkdir, readdir, readFile, readlink, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { sha256 } from "./acquire.mjs";

/** The checkout's files and folders that every payload carries next to its runtime packages. */
const APPLICATION_FILES = [
  "dist",
  "models",
  "mcp.default.json",
  "LICENSE",
  "NOTICE",
  "TRADEMARKS.md",
];

/**
 * Copies the application files from a checkout into a payload's application folder. The removed
 * Laya decision model was downloaded to `models/desplega` (1.7 GB), and a checkout that ran its
 * prepare script may still have it, so no payload carries that folder.
 */
export async function copyApplication(root, application) {
  const decisionModel = join(root, "models", "desplega");
  for (const name of APPLICATION_FILES)
    await cp(join(root, name), join(application, name), {
      recursive: true,
      filter: (source) => source !== decisionModel && !source.startsWith(decisionModel + sep),
    });
}

export function nativeAllowed(path, os, arch) {
  const onnx = /(?:^|\/)onnxruntime-node\/bin\/napi-v\d+\/([^/]+)\/([^/]+)/.exec(path);
  if (onnx && (onnx[1] !== os || onnx[2] !== arch)) return false;
  return !/(?:^|\/)(?:\.cache|\.npm|\.git|\.DS_Store)(?:\/|$)/.test(path);
}
export async function pruneNative(root, os, arch) {
  async function walk(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (!nativeAllowed(relative(root, path).split(sep).join("/"), os, arch))
        await rm(path, { recursive: true });
      else if (item.isDirectory()) await walk(path);
    }
  }
  await walk(root);
}
export async function inventory(root) {
  const files = [];
  async function walk(directory) {
    for (const name of (await readdir(directory)).sort()) {
      const file = join(directory, name);
      const path = relative(root, file).split(sep).join("/");
      const info = await lstat(file);
      if (info.isDirectory()) await walk(file);
      else if (info.isFile())
        files.push({ path, type: "0", size: info.size, sha256: await sha256(file) });
      else if (info.isSymbolicLink()) {
        const link = await readlink(file);
        const target = resolve(directory, link);
        if (!target.startsWith(`${resolve(root)}${sep}`))
          throw new Error("Escaping staged dependency link");
        files.push({ path, type: "2", link });
      } else throw new Error("Unsupported staged dependency file");
    }
  }
  await walk(root);
  return files;
}
export async function inventoryDirectories(root) {
  const directories = [];
  async function walk(directory) {
    for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (!item.isDirectory()) continue;
      const path = join(directory, item.name);
      directories.push(relative(root, path).split(sep).join("/"));
      await walk(path);
    }
  }
  await walk(root);
  return directories.sort();
}
export async function notices(directory, output, prefix = "", { nested = true } = {}) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    const target = join(prefix, item.name);
    if (item.isDirectory()) {
      // `nested: false` reads one package: the packages installed inside it are asked separately.
      if (nested || item.name !== "node_modules") await notices(path, output, target, { nested });
    } else if (
      item.isFile() &&
      /^(licen[cs]e|notice|copying|ofl)(\.|$)|upstream-license/i.test(item.name)
    ) {
      await mkdir(join(output, prefix), { recursive: true });
      await cp(path, join(output, target));
    }
  }
}

const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*/;
/** Type declarations and source maps: read by tools, never by the running backend. */
const BUILD_ONLY_FILE = /\.d\.[cm]?ts(?:\.map)?$|\.(?:[cm]?js|css)\.map$/;

/** The packages a JavaScript source imports by name, without Node's own modules. */
export function importedPackages(source) {
  const names = new Set();
  const pattern =
    /(?:\bfrom|\bimport|\brequire(?:\.resolve)?\s*\(|\bimport\s*\()\s*\(?\s*["']([^"'\s]+)["']/g;
  for (const [, specifier] of source.matchAll(pattern)) {
    const name = specifier.startsWith("node:") ? null : NAME.exec(specifier)?.[0];
    if (name && !builtinModules.includes(name)) names.add(name);
  }
  return names;
}

const present = (path) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** Where Node finds `name` when a file in `from` imports it, or null. */
async function resolvePackage(from, name, root) {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, "node_modules", name);
    if (await present(join(candidate, "package.json"))) return candidate;
    if (directory === root || directory === dirname(directory)) return null;
  }
}

/**
 * The installed packages the backend can load: those its compiled code imports, and everything
 * they declare as a dependency, to any depth. The interface's libraries are not among them: the
 * interface is compiled into `dist/renderer`, and the desktop shell into its own file.
 */
export async function runtimePackages(application, { skip = ["renderer", "shell"] } = {}) {
  const roots = await backendImports(join(application, "dist"), { skip });
  const kept = new Set();
  const queue = [];
  const keep = async (from, name) => {
    const directory = await resolvePackage(from, name, application);
    if (!directory || kept.has(directory)) return;
    kept.add(directory);
    queue.push(directory);
  };
  for (const name of roots) await keep(application, name);
  for (let directory = queue.pop(); directory; directory = queue.pop()) {
    const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    for (const field of DEPENDENCY_FIELDS)
      for (const name of Object.keys(manifest[field] ?? {})) await keep(directory, name);
  }
  return kept;
}

const DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];

/** The packages the backend's compiled code under `dist` imports by name. */
export async function backendImports(dist, { skip = ["renderer", "shell"] } = {}) {
  const roots = new Set();
  async function scan(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory()) await scan(path);
      else if (/\.[cm]?js$/.test(item.name))
        for (const name of importedPackages(await readFile(path, "utf8"))) roots.add(name);
    }
  }
  for (const item of await readdir(dist, { withFileTypes: true }))
    if (item.isDirectory() && !skip.includes(item.name)) await scan(join(dist, item.name));
    else if (/\.[cm]?js$/.test(item.name))
      for (const name of importedPackages(await readFile(join(dist, item.name), "utf8")))
        roots.add(name);
  return roots;
}

/**
 * The same answer as `runtimePackages`, read from the lockfile before anything is installed: the
 * lockfile entries (`node_modules/a/node_modules/b`) the packages named in `roots` need, to any
 * depth. A name is looked up as Node would, from the package that asks outwards.
 */
export function lockedRuntimePackages(lock, roots) {
  const entries = lock.packages ?? {};
  const find = (from, name) => {
    for (let at = from; ; ) {
      const key = `${at ? `${at}/` : ""}node_modules/${name}`;
      if (entries[key]) return key;
      if (!at) return null;
      const cut = at.lastIndexOf("/node_modules/");
      at = cut < 0 ? "" : at.slice(0, cut);
    }
  };
  const kept = new Set();
  const queue = [];
  const keep = (from, name) => {
    const key = find(from, name);
    if (!key || kept.has(key) || entries[key].dev || entries[key].link) return;
    kept.add(key);
    queue.push(key);
  };
  for (const name of roots) keep("", name);
  for (let key = queue.pop(); key; key = queue.pop())
    for (const field of DEPENDENCY_FIELDS)
      for (const name of Object.keys(entries[key][field] ?? {})) keep(key, name);
  return kept;
}

/**
 * A manifest and lockfile that install only the `kept` lockfile entries, each exactly as the full
 * lockfile pins it: the same version, source and integrity hash, in the same place. The project's
 * own overrides stay, because the lockfile was resolved under them.
 */
export function runtimeInstall(manifest, lock, kept) {
  const direct = (field) =>
    Object.fromEntries(
      Object.entries(manifest[field] ?? {}).filter(([name]) => kept.has(`node_modules/${name}`)),
    );
  const fields = {
    dependencies: direct("dependencies"),
    optionalDependencies: direct("optionalDependencies"),
  };
  for (const field of Object.keys(fields))
    if (Object.keys(fields[field]).length === 0) delete fields[field];
  const slim = {
    name: manifest.name,
    version: manifest.version,
    ...(manifest.type ? { type: manifest.type } : {}),
    ...fields,
    ...(manifest.overrides ? { overrides: manifest.overrides } : {}),
  };
  const packages = { "": { name: manifest.name, version: manifest.version, ...fields } };
  for (const [key, entry] of Object.entries(lock.packages ?? {}))
    if (kept.has(key)) packages[key] = entry;
  return {
    manifest: slim,
    lock: {
      name: lock.name,
      version: lock.version,
      lockfileVersion: lock.lockfileVersion,
      requires: true,
      packages,
    },
  };
}

/**
 * Licence notices for the production packages that are not installed into the payload: the
 * interface's libraries, which are compiled into `dist/renderer`. They are read from the
 * checkout's own install, and only from a package whose version is the one the lockfile pins, so
 * a stale checkout stops the build instead of shipping another version's notice. Returns how many
 * packages were read.
 */
export async function checkoutNotices(modules, lock, installed, output) {
  let read = 0;
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key || entry.dev || entry.link || installed.has(key)) continue;
    const directory = join(modules, ...key.slice("node_modules/".length).split("/"));
    const manifest = await readFile(join(directory, "package.json"), "utf8").then(
      JSON.parse,
      () => null,
    );
    if (!manifest) {
      // Another platform's optional package is not installed here, and is not in the interface.
      if (entry.optional || entry.devOptional || entry.peer) continue;
      throw new Error(`${key} is not installed in this checkout; run npm ci and build again`);
    }
    if (manifest.version !== entry.version)
      throw new Error(
        `${key} is ${manifest.version} in this checkout, but the lockfile pins ${entry.version}; run npm ci and build again`,
      );
    await notices(directory, output, join(...key.slice("node_modules/".length).split("/")), {
      nested: false,
    });
    read++;
  }
  return read;
}

/**
 * Removes from the staged application what the running backend never reads: packages outside
 * `runtimePackages`, command shims, type declarations and source maps. Licence notices are
 * collected before this runs, so every package compiled into the interface keeps its notice.
 */
export async function pruneToRuntime(application) {
  const kept = await runtimePackages(application);
  if (kept.size === 0)
    throw new Error("The backend imports no installed package; refusing to prune");
  const removed = { packages: 0, files: 0 };
  async function sweep(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory()) {
        if (item.name === "node_modules") await modules(path);
        else await sweep(path);
      } else if (BUILD_ONLY_FILE.test(item.name)) {
        await rm(path);
        removed.files++;
      }
    }
  }
  async function modules(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (!item.isDirectory() && !item.isSymbolicLink()) continue;
      if (item.name === ".bin") await rm(path, { recursive: true });
      else if (item.name.startsWith("@")) {
        await modules(path);
        if ((await readdir(path)).length === 0) await rm(path, { recursive: true });
      } else if (kept.has(path)) await sweep(path);
      else {
        await rm(path, { recursive: true });
        removed.packages++;
      }
    }
  }
  await modules(join(application, "node_modules"));
  return { kept: kept.size, ...removed };
}
