// Builds the unsigned desktop package for the operating system and architecture this runs on.
// It never cross-builds, signs with a real identity, or publishes.
//
// Layout inside the package's resources directory:
//   app.asar   the bundled shell (one file) and its manifest
//   backend/   the verified payload tree the Docker image is also built from
//   node/      the pinned Node.js runtime the backend runs on (never Electron's)
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { acquirePayload } from "./distribution/acquire.mjs";
import { runCommand } from "./distribution/command.mjs";
import { platform } from "./distribution/descriptor.mjs";
import { signerFromEnvironment, signFile, signTree } from "./sign-windows.mjs";
import { stageTunnel } from "./stage-tunnel.mjs";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("..", import.meta.url));

/** The Node.js release the backend runs on, with the official SHA-256 of each archive. */
export const BACKEND_NODE = Object.freeze({
  version: "24.22.0",
  sha256: Object.freeze({
    "darwin-arm64": "6a9724d9b50a5f22b4816cded441b5a8d9ddae546191a5e5b7efa5a5e2ee26d5",
    "linux-arm64": "b7e7991d5407815adfa74a2a9cd4db683552c8ce32ff4a295c22e972849c3f5d",
    "linux-x64": "28ea0a438de9a13bd7891fd758eee6c7819ee8af5442dfd8d45bd65e56d4228c",
    "win32-arm64": "3a5c209a5bc59e65b3bc0fa13ed5e166a26bd3d55332847f498b76b037408d61",
    "win32-x64": "f9683a19877e12a9b167305c8db71040d812876359de21f0d2e97c3f321f80c3",
  }),
});

/** Desktop targets this script can package: every target with an adapter and a pinned runtime. */
export const DESKTOP_TARGETS = Object.freeze(Object.keys(BACKEND_NODE.sha256));

/**
 * The official Node.js archive for a target. Windows releases are zip files named `win`, with
 * `node.exe` at their top level; the others are tarballs with `bin/node`.
 */
export function nodeArchive(target) {
  const sha256 = BACKEND_NODE.sha256[target];
  if (!sha256) throw new Error(`No desktop package is built for ${target}`);
  const [os, arch] = target.split("-");
  const name =
    os === "win32"
      ? `node-v${BACKEND_NODE.version}-win-${arch}.zip`
      : `node-v${BACKEND_NODE.version}-${target}.tar.gz`;
  return { name, sha256, url: `https://nodejs.org/dist/v${BACKEND_NODE.version}/${name}` };
}

/**
 * Hardening applied to every package. The Node.js command-line inspect
 * fuse stays off, so a packaged app cannot be driven through a debugger port.
 */
export const ELECTRON_FUSES = Object.freeze({
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  // Cookie encryption stays off: the interface keeps its session in page storage, not cookies,
  // and turning it on makes macOS ask for keychain access on behalf of the app.
  enableCookieEncryption: false,
  onlyLoadAppFromAsar: true,
  enableEmbeddedAsarIntegrityValidation: true,
  grantFileProtocolExtraPrivileges: false,
});

/** Where a released Code60 looks for updates. */
export const RELEASE_FEED = Object.freeze({
  provider: "github",
  owner: "CodeManufactoryLLC",
  repo: "Code60",
});

/**
 * What a package trusts when it updates itself; the shell reads it from inside the
 * application archive. An unsigned build has no metadata key and no release signature, so it
 * never updates itself; on Windows the shell asks instead who signed the running program. A feed
 * other than the release feed is accepted only on this computer's loopback address, which is how
 * the update test serves one.
 */
export function updatePolicy({ feed, metadataKey, releaseSigned } = {}) {
  if (feed !== undefined && !/^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/[\w./-]*)?$/.test(feed))
    throw new Error("A test update feed must be an http://127.0.0.1 address");
  return {
    feed: feed === undefined ? { ...RELEASE_FEED } : { provider: "generic", url: feed },
    metadataKey: metadataKey || null,
    releaseSigned: releaseSigned === true,
  };
}

/** The electron-builder configuration for one staged build. Pure, so tests can pin it. */
export function builderConfiguration({
  stage,
  output,
  version,
  os,
  formats,
  electronVersion,
  policy = updatePolicy(),
  signer = { kind: "none" },
}) {
  return {
    // Named explicitly: the staged project has no dependencies to read the version from.
    electronVersion,
    appId: "com.codemanufactory.code60",
    productName: "Code60",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder expands these macros.
    artifactName: "Code60-${version}-${os}-${arch}.${ext}",
    directories: { app: "app", output, buildResources: join(repository, "packaging") },
    extraMetadata: { version },
    files: ["main.js", "package.json", "update-policy.json"],
    asar: true,
    npmRebuild: false,
    // Names the feed so the packaging tool writes the release metadata the updater reads. Nothing
    // is uploaded: every build is run with publishing off.
    publish: [policy.feed],
    // One metadata name for every version. Left on, a prerelease such as 1.0.0-alpha.3 would
    // write alpha.yml, which an app asking the feed for the latest release never reads.
    detectUpdateChannel: false,
    extraResources: [
      { from: join(stage, "node"), to: "node" },
      { from: join(repository, "packaging", "icon.png"), to: "icon.png" },
      // The menu bar template image, at 1x and 2x; the names must keep their "Template" suffix.
      ...(os === "darwin"
        ? ["trayTemplate.png", "trayTemplate@2x.png"].map((name) => ({
            from: join(repository, "packaging", name),
            to: name,
          }))
        : []),
      ...(os === "win32"
        ? [{ from: join(repository, "packaging", "icon.ico"), to: "icon.ico" }]
        : []),
    ],
    // The backend tree is copied here, before signing, because the packaging tool drops every
    // node_modules directory from extraResources.
    afterPack: async (context) => {
      const resources =
        os === "darwin"
          ? join(
              context.appOutDir,
              `${context.packager.appInfo.productFilename}.app`,
              "Contents",
              "Resources",
            )
          : join(context.appOutDir, "resources");
      await cp(join(stage, "backend"), join(resources, "backend"), {
        recursive: true,
        verbatimSymlinks: true,
      });
      // Windows: the programs beside the shell (the host helper, native add-ons) are signed here,
      // before the installer is built around them. Files their own publisher signed are left.
      if (os === "win32") await signTree(signer, resources);
    },
    afterSign: async (context) => {
      if (os !== "darwin") return;
      const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
      await execute("codesign", ["--force", "--deep", "--sign", "-", app], {
        timeout: 20 * 60_000,
        maxBuffer: 8 * 1024 ** 2,
      });
      await execute("codesign", ["--verify", "--deep", "--strict", app], {
        timeout: 20 * 60_000,
        maxBuffer: 8 * 1024 ** 2,
      });
    },
    electronFuses: { ...ELECTRON_FUSES, resetAdHocDarwinSignature: os === "darwin" },
    // Formats are named only for the operating system being built: the packaging tool validates
    // both sections, and each rejects the other's formats.
    mac: {
      category: "public.app-category.developer-tools",
      ...(os === "darwin" ? { target: formats } : {}),
      // Unsigned build. The packaging tool's own signing step is skipped: its signing library
      // opens every file in the app at once, and the backend tree has about 100,000 files, so it
      // runs out of file handles and then stops without an error. The ad-hoc signature that Apple
      // Silicon requires is applied in afterSign below with codesign, which has no such limit.
      // Release signing and notarization belong to the release phase and replace this.
      identity: null,
      hardenedRuntime: false,
      notarize: false,
    },
    linux: {
      category: "Development",
      executableName: "code60",
      ...(os === "linux" ? { target: formats } : {}),
    },
    // With no signer configured the packaging tool signs nothing. With one, it hands every file
    // it would sign (the app, the uninstaller, the installer) to scripts/sign-windows.mjs.
    win: {
      icon: join(repository, "packaging", "icon.ico"),
      ...(os === "win32" ? { target: formats } : {}),
      ...(signer.kind === "none"
        ? {}
        : {
            signtoolOptions: {
              sign: (configuration) => signFile(signer, configuration.path),
              signingHashAlgorithms: ["sha256"],
            },
          }),
    },
    // A per-user installer: no administrator rights, installed under the user's own profile.
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: false,
    },
  };
}

const defaultFormats = (os) =>
  os === "darwin" ? ["dmg", "zip"] : os === "win32" ? ["nsis"] : ["AppImage", "deb"];

/**
 * The archive tool. On Windows it is the bsdtar that ships with the system, which reads zip
 * archives and drive-letter paths; a GNU tar earlier on the search path would read neither.
 */
const tarTool = () =>
  process.env.SystemRoot ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar";

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** Downloads the pinned Node.js archive, verifies its checksum, and extracts it to `destination`. */
async function stageNode(target, destination, signal) {
  const archive = nodeArchive(target);
  const cache = join(repository, "build", "desktop", "cache");
  const file = join(cache, archive.name);
  await mkdir(cache, { recursive: true });
  const cached = await stat(file).then(
    () => true,
    () => false,
  );
  if (!cached || (await sha256(file)) !== archive.sha256) {
    const response = await fetch(archive.url, { redirect: "error", signal });
    if (!response.ok || !response.body) throw new Error(`Could not download ${archive.name}`);
    const partial = `${file}.partial`;
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
    if ((await sha256(partial)) !== archive.sha256) {
      await rm(partial, { force: true });
      throw new Error(`Checksum mismatch for ${archive.name}`);
    }
    await rename(partial, file);
  }
  await mkdir(destination, { recursive: true });
  // Only the runtime itself ships: no npm, no headers, no documentation. Every target keeps it at
  // `node/bin/<executable>`, where the shell looks for it.
  const prefix = archive.name.replace(/\.(?:tar\.gz|zip)$/, "");
  const windows = archive.name.endsWith(".zip");
  await execute(
    tarTool(),
    [
      "-xf",
      file,
      "-C",
      destination,
      "--strip-components=1",
      windows ? `${prefix}/node.exe` : `${prefix}/bin/node`,
      `${prefix}/LICENSE`,
    ],
    { signal, timeout: 120_000 },
  );
  if (windows) {
    await mkdir(join(destination, "bin"));
    await rename(join(destination, "node.exe"), join(destination, "bin", "node.exe"));
  }
}

/** The manifest of the packaged shell: what the packaging tool names the application from. */
export const shellManifest = (version) =>
  `${JSON.stringify(
    {
      name: "code60",
      productName: "Code60",
      version,
      description: "Desktop application for orchestrating coding agents",
      author: "Code Manufactory LLC",
      license: "Apache-2.0",
      homepage: "https://github.com/CodeManufactoryLLC/code60",
      type: "module",
      main: "main.js",
    },
    null,
    2,
  )}\n`;

/** Bundles the shell and everything it imports into one file; Electron itself stays external. */
async function stageShell(stage, version, policy) {
  const { build } = await import("vite");
  const app = join(stage, "app");
  await build({
    configFile: false,
    logLevel: "warn",
    root: repository,
    build: {
      ssr: join(repository, "dist", "shell", "main.js"),
      outDir: app,
      emptyOutDir: true,
      minify: false,
      target: "node22",
      rollupOptions: {
        external: ["electron"],
        output: { entryFileNames: "main.js", format: "es" },
      },
    },
    ssr: { noExternal: true },
  });
  await writeFile(join(app, "package.json"), shellManifest(version));
  await writeFile(join(app, "update-policy.json"), `${JSON.stringify(policy, null, 2)}\n`);
}

/** Verifies and extracts the payload named by `descriptorPath` into the stage's backend directory. */
async function stageBackend(descriptorPath, stage, signal) {
  const descriptor = JSON.parse(await readFile(descriptorPath, "utf8"));
  // The payload extractor requires a canonical parent; macOS temporary directories are links.
  const parent = await realpath(await mkdtemp(join(tmpdir(), "code60-desktop-payload-")));
  try {
    const candidate = await acquirePayload(descriptor, {
      parent,
      signal,
      transport: () => createReadStream(join(dirname(descriptorPath), descriptor.archive.name)),
    });
    await cp(candidate.root, join(stage, "backend"), { recursive: true, verbatimSymlinks: true });
    return descriptor;
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

export function parsePackageDesktopArgs(args, cwd = repository) {
  let descriptorPath;
  let directoryOnly = false;
  let output;
  const named = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--dir") directoryOnly = true;
    else if (arg === "--output") {
      output = args[++index];
      if (!output) throw new Error("--output requires a directory.");
    } else if (["--update-feed", "--update-key", "--package-version", "--formats"].includes(arg)) {
      named[arg] = args[++index];
      if (!named[arg]) throw new Error(`${arg} requires a value.`);
    } else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else if (!descriptorPath) descriptorPath = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  const target = platform();
  return {
    target,
    directoryOnly,
    output: resolve(cwd, output ?? `release/desktop/${target}`),
    descriptorPath: resolve(cwd, descriptorPath ?? `release/payloads/${target}.json`),
    // For the update test only: a loopback feed, the key its metadata is signed with, a version
    // to stand for an earlier release, and the formats to build.
    ...(named["--update-feed"] || named["--update-key"]
      ? {
          policy: updatePolicy({
            feed: named["--update-feed"],
            metadataKey: named["--update-key"],
          }),
        }
      : {}),
    ...(named["--package-version"] ? { version: named["--package-version"] } : {}),
    ...(named["--formats"] ? { formats: named["--formats"].split(",") } : {}),
  };
}

export async function packageDesktop(options, { signal } = {}) {
  const { target, descriptorPath, directoryOnly, output } = options;
  if (!DESKTOP_TARGETS.includes(target))
    throw new Error(`No desktop package is built for ${target}`);
  const [os] = target.split("-");
  // Outside the repository, so the packaging tool finds no parent manifest or node_modules.
  const stage = join(await realpath(tmpdir()), `code60-desktop-stage-${target}`);
  await rm(stage, { recursive: true, force: true });
  await rm(output, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  const descriptor = await stageBackend(descriptorPath, stage, signal);
  const version = options.version ?? descriptor.version;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version))
    throw new Error(`Not a package version: ${version}`);
  const policy = options.policy ?? updatePolicy();
  // Signing is configured by the environment and applies to Windows packages only.
  const signer = os === "win32" ? (options.signer ?? signerFromEnvironment()) : { kind: "none" };
  await stageNode(target, join(stage, "node"), signal);
  await stageTunnel(target, join(stage, "backend", "dist", "tunnel"), signal);
  await stageShell(stage, version, policy);
  const manifest = JSON.parse(await readFile(join(repository, "package.json"), "utf8"));
  // The packaging tool requires a project manifest; this one declares nothing to collect.
  await writeFile(
    join(stage, "package.json"),
    `${JSON.stringify({ name: "code60-desktop-stage", version, private: true })}\n`,
  );
  const formats = directoryOnly ? ["dir"] : (options.formats ?? defaultFormats(os));
  const { Arch, Platform, build } = await import("electron-builder");
  const artifacts = await build({
    // The stage is the whole project: the repository's own dependencies must never be collected.
    projectDir: stage,
    // Exactly this operating system, this architecture and these formats; nothing is inferred.
    targets: (os === "darwin"
      ? Platform.MAC
      : os === "win32"
        ? Platform.WINDOWS
        : Platform.LINUX
    ).createTarget(formats, Arch[process.arch]),
    publish: "never",
    config: builderConfiguration({
      stage,
      output,
      version,
      os,
      formats,
      electronVersion: manifest.devDependencies.electron,
      policy,
      signer,
    }),
  });
  // A build that reports nothing built is a failure, not an empty success.
  if (!directoryOnly && artifacts.length === 0)
    throw new Error(`No ${formats.join(" or ")} was produced for ${target}`);
  console.log(
    `Desktop package built in ${output}${artifacts.length ? `:\n${artifacts.join("\n")}` : ""}`,
  );
  return { output, artifacts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The packaging tool can abandon its work after an internal error without rejecting, which lets
  // the process end with a success code. Finishing is therefore recorded explicitly.
  let finished = false;
  process.once("beforeExit", () => {
    if (finished || process.exitCode) return;
    console.error("Desktop packaging stopped before it finished.");
    process.exitCode = 1;
  });
  await runCommand(async (signal) => {
    await packageDesktop(parsePackageDesktopArgs(process.argv.slice(2)), { signal });
  });
  finished = true;
}
