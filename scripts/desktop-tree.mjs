// The handoff of an accepted desktop package tree from the package job to the release job
// (KB-ARCH-010, layers L2 and L3). The package job records every file of the unpacked tree it
// tested; the release job signs that tree only after it has checked that nothing was added,
// removed or changed, and that it was built from the commit being released.
//
//   node scripts/desktop-tree.mjs write  <tree> <manifest> [--descriptor <payload descriptor>]
//   node scripts/desktop-tree.mjs verify <tree> <manifest> [--commit <sha>] [--target <target>]
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { runCommand } from "./distribution/command.mjs";
import { platform } from "./distribution/descriptor.mjs";

const MANIFEST_BYTES = 64 * 1024 ** 2;

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** Every file under `root` with its size and SHA-256, by forward-slash path, in a stable order. */
export async function treeFiles(root) {
  const files = [];
  async function walk(directory, prefix) {
    const items = await readdir(directory, { withFileTypes: true });
    for (const item of items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(directory, item.name);
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(path, name);
      else if (item.isFile())
        files.push({ path: name, size: (await lstat(path)).size, sha256: await sha256(path) });
      // A link could name a file outside the tree, which would then be signed and shipped.
      else throw new Error(`The package tree holds something that is not a file: ${name}`);
    }
  }
  await walk(root, "");
  return files;
}

/** Records the tree at `root` as built from the payload the descriptor names. */
export async function writeTreeManifest(root, manifestPath, descriptor) {
  const { commit, version, os, arch, dirty } = descriptor;
  if (!/^[a-f0-9]{40}$/.test(commit ?? "") || typeof version !== "string")
    throw new Error("A package tree is recorded only for a committed build");
  const manifest = {
    commit,
    version,
    target: `${os}-${arch}`,
    // A build with uncommitted changes is recorded as one, and is never released.
    dirty: dirty !== false,
    files: await treeFiles(root),
  };
  if (manifest.files.length === 0) throw new Error(`No files under ${root}`);
  await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`);
  return manifest;
}

/**
 * Checks the tree at `root` against its manifest, and the manifest against the commit and target
 * being released when those are given. Returns the manifest; throws on the first difference.
 */
export async function verifyTree(root, manifestPath, { commit, target } = {}) {
  // One open file for the size check and the read, so the file measured is the file parsed.
  const handle = await open(manifestPath, "r");
  let manifest;
  try {
    const status = await handle.stat();
    if (!status.isFile()) throw new Error("The package tree manifest is not valid");
    if (status.size > MANIFEST_BYTES) throw new Error("The package tree manifest is too large");
    try {
      manifest = JSON.parse(await handle.readFile("utf8"));
    } catch {
      throw new Error("The package tree manifest is not valid");
    }
  } finally {
    await handle.close();
  }
  if (
    !/^[a-f0-9]{40}$/.test(manifest?.commit ?? "") ||
    typeof manifest.version !== "string" ||
    typeof manifest.target !== "string" ||
    !Array.isArray(manifest.files)
  )
    throw new Error("The package tree manifest is not valid");
  if (commit !== undefined && manifest.commit !== commit)
    throw new Error(`The package tree was built from ${manifest.commit}, not ${commit}`);
  if (commit !== undefined && manifest.dirty !== false)
    throw new Error("The package tree was built with uncommitted changes");
  if (target !== undefined && manifest.target !== target)
    throw new Error(`The package tree is for ${manifest.target}, not ${target}`);
  const recorded = new Map(manifest.files.map((file) => [file.path, file]));
  const found = await treeFiles(root);
  for (const file of found) {
    const expected = recorded.get(file.path);
    if (!expected) throw new Error(`The package tree has a file that was not tested: ${file.path}`);
    if (expected.size !== file.size || expected.sha256 !== file.sha256)
      throw new Error(`A file of the package tree changed after it was tested: ${file.path}`);
    recorded.delete(file.path);
  }
  const [missing] = recorded.keys();
  if (missing !== undefined) throw new Error(`The package tree is missing a file: ${missing}`);
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommand(async () => {
    const [action, root, manifestPath, ...rest] = process.argv.slice(2);
    const named = {};
    for (let index = 0; index < rest.length; index += 2) {
      if (!["--descriptor", "--commit", "--target"].includes(rest[index]) || !rest[index + 1])
        throw new Error(`Unknown or incomplete option: ${rest[index]}`);
      named[rest[index]] = rest[index + 1];
    }
    if (!root || !manifestPath || !["write", "verify"].includes(action))
      throw new Error("Usage: desktop-tree.mjs write|verify <tree> <manifest> [options]");
    if (action === "write") {
      const descriptor = JSON.parse(
        await readFile(
          resolve(named["--descriptor"] ?? `release/payloads/${platform()}.json`),
          "utf8",
        ),
      );
      const manifest = await writeTreeManifest(resolve(root), resolve(manifestPath), descriptor);
      console.log(
        `Recorded ${manifest.files.length} files of the ${manifest.target} package tree.`,
      );
    } else {
      const manifest = await verifyTree(resolve(root), resolve(manifestPath), {
        commit: named["--commit"],
        target: named["--target"],
      });
      console.log(
        `Package tree verified: ${manifest.files.length} files, ${manifest.target}, ${manifest.commit}.`,
      );
    }
  });
}
