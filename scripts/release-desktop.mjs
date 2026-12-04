// Release signing for the Windows desktop package (KB-ARCH-010, layer L3; KB-ARCH-011).
//
// Nothing is compiled here. The input is the unpacked package tree the package job built and
// tested, with the manifest it recorded. This script checks the tree against that manifest and
// the commit being released, signs every program file in it, wraps the signed tree in an
// installer (assembly only: the packaging tool is told the tree is already packed), signs the
// installer, and checks every signature. It never publishes: what it prints is what a release
// would attach.
//
// Programs inside a finished installer cannot be signed, which is why the handoff is the tree
// and not the installer the package job tested. The installer made here holds the same files,
// byte for byte, apart from the signatures.
//
//   node scripts/release-desktop.mjs --target win32-x64 --tree <dir> --manifest <file>
//        --commit <sha> [--output <dir>]
//
// The signer comes from the environment (scripts/sign-windows.mjs). CODE60_SIGN_PUBLISHER, when
// set, is the publisher every signature made here must name.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { verifyTree } from "./desktop-tree.mjs";
import { runCommand } from "./distribution/command.mjs";
import { builderConfiguration, shellManifest } from "./package-desktop.mjs";
import { signableFiles, signatureOf, signerFromEnvironment, signTree } from "./sign-windows.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
const RELEASE_TARGETS = ["win32-x64", "win32-arm64"];

export function parseReleaseDesktopArgs(args, cwd = repository) {
  const named = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    if (!["--target", "--tree", "--manifest", "--commit", "--output"].includes(name))
      throw new Error(`Unknown option: ${name}`);
    if (!args[index + 1]) throw new Error(`${name} requires a value.`);
    named[name] = args[index + 1];
  }
  for (const name of ["--target", "--tree", "--manifest", "--commit"])
    if (!named[name]) throw new Error(`${name} is required.`);
  if (!RELEASE_TARGETS.includes(named["--target"]))
    throw new Error(`No release signing for ${named["--target"]}`);
  if (!/^[a-f0-9]{40}$/.test(named["--commit"]))
    throw new Error("--commit must be a full commit id.");
  return {
    target: named["--target"],
    tree: resolve(cwd, named["--tree"]),
    manifest: resolve(cwd, named["--manifest"]),
    commit: named["--commit"],
    output: resolve(cwd, named["--output"] ?? `release/signed/${named["--target"]}`),
  };
}

/**
 * Checks that every program file under `tree`, and each of `files`, carries a signature Windows
 * accepts, and that the ones this release signed name one publisher: `expected` when given.
 * Returns that publisher.
 */
export async function assertSigned({ tree, signed, files, expected }, options = {}) {
  const ours = new Set([...signed, ...files]);
  let publisher = expected ?? null;
  for (const file of [...(await signableFiles(tree)), ...files]) {
    const signature = await signatureOf(file, options);
    if (signature.status !== "Valid" || !signature.publisher)
      throw new Error(`Not signed, or not accepted by Windows: ${file} (${signature.status})`);
    if (!ours.has(file)) continue;
    publisher ??= signature.publisher;
    if (signature.publisher !== publisher)
      throw new Error(`${file} is signed by ${signature.publisher}, not ${publisher}`);
  }
  if (!publisher) throw new Error("This release signed nothing");
  return publisher;
}

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

export async function releaseDesktop(options, { env = process.env } = {}) {
  const { target, tree, manifest: manifestPath, commit, output } = options;
  const signer = signerFromEnvironment(env);
  if (signer.kind === "none") throw new Error("A release needs a signer: set CODE60_SIGN_MODE.");
  const [os, arch] = target.split("-");
  const manifest = await verifyTree(tree, manifestPath, { commit, target });

  const { signed, kept } = await signTree(signer, tree);
  console.log(`Signed ${signed.length} program files; ${kept.length} keep their own publisher's.`);

  // The packaging tool needs a project to name the application from. It packs nothing: the tree
  // is handed to it as already packed, so no hook, fuse or file of the build runs or changes.
  const stage = join(await realpath(tmpdir()), `code60-release-stage-${target}`);
  await rm(stage, { recursive: true, force: true });
  await rm(output, { recursive: true, force: true });
  await mkdir(join(stage, "app"), { recursive: true });
  await writeFile(join(stage, "app", "package.json"), shellManifest(manifest.version));
  await writeFile(
    join(stage, "package.json"),
    `${JSON.stringify({ name: "code60-release-stage", version: manifest.version, private: true })}\n`,
  );
  const electronVersion = JSON.parse(await readFile(join(repository, "package.json"), "utf8"))
    .devDependencies.electron;
  const { Arch, Platform, build } = await import("electron-builder");
  const artifacts = await build({
    projectDir: stage,
    prepackaged: tree,
    targets: Platform.WINDOWS.createTarget(["nsis"], Arch[arch]),
    publish: "never",
    config: builderConfiguration({
      stage,
      output,
      version: manifest.version,
      os,
      formats: ["nsis"],
      electronVersion,
      signer,
    }),
  });
  const installers = artifacts.filter((file) => file.endsWith(".exe"));
  if (installers.length !== 1)
    throw new Error(`Expected one installer, found ${installers.length}`);

  const publisher = await assertSigned({
    tree,
    signed,
    files: installers,
    expected: env.CODE60_SIGN_PUBLISHER || undefined,
  });
  const produced = [];
  for (const name of (await readdir(output)).sort()) {
    if (!/\.(?:exe|yml|blockmap)$/.test(name)) continue;
    produced.push({ name, sha256: await sha256(join(output, name)) });
  }
  console.log(`Release package for ${target} ${manifest.version}, signed by ${publisher}:`);
  for (const file of produced) console.log(`  ${file.sha256}  ${file.name}`);
  console.log("Nothing was published.");
  return { publisher, installer: installers[0], produced };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let finished = false;
  process.once("beforeExit", () => {
    if (finished || process.exitCode) return;
    console.error("Release packaging stopped before it finished.");
    process.exitCode = 1;
  });
  await runCommand(async () => {
    await releaseDesktop(parseReleaseDesktopArgs(process.argv.slice(2)));
    finished = true;
  });
}
