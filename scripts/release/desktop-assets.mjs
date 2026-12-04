import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { digest, versionOf } from "./common.mjs";

// The five targets Desktop packages (L2) builds, in the order the release page lists them.
// Each one uploads an artifact named desktop-<target> holding the installer named here.
export const DESKTOP_TARGETS = [
  {
    target: "win32-x64",
    file: "win-x64.exe",
    system: "Windows 10 or 11, x64 (most PCs)",
  },
  {
    target: "win32-arm64",
    file: "win-arm64.exe",
    system: "Windows 10 or 11, arm64",
  },
  {
    target: "darwin-arm64",
    file: "mac-arm64.dmg",
    system: "macOS on Apple Silicon",
  },
  { target: "linux-x64", file: "linux-x86_64.AppImage", system: "Linux x64" },
  {
    target: "linux-arm64",
    file: "linux-arm64.AppImage",
    system: "Linux arm64",
  },
];
export const CHECKSUMS = "SHA256SUMS";

export function desktopAssetName(version, file) {
  return `Code60-${version}-${file}`;
}

// A release may only use a full Desktop packages run of the release commit on main. A run
// started by hand can be narrowed to one target or skip packaging, so it never counts.
export function acceptedDesktopRun(runs, sha) {
  const accepted = runs
    .filter(
      (run) =>
        run.path === ".github/workflows/desktop.yml" &&
        run.head_branch === "main" &&
        run.head_sha === sha &&
        (run.event === "push" || run.event === "schedule") &&
        run.status === "completed" &&
        run.conclusion === "success",
    )
    .sort((a, b) => b.id - a.id);
  if (accepted.length === 0)
    throw new Error(
      `No Desktop packages run on main passed for ${sha}. Rerun the failed jobs of its run, then try again.`,
    );
  return accepted[0];
}

// `gh run download` puts each artifact in a folder named after it. Every target must bring
// exactly its installer for this version; other files in the artifact (the macOS update zip,
// a Linux deb) are not attached.
export async function collectDesktopAssets(directory, tag) {
  const { version } = versionOf(tag);
  const assets = [];
  for (const { target, file, system } of DESKTOP_TARGETS) {
    const name = desktopAssetName(version, file);
    const folder = join(directory, `desktop-${target}`);
    let entries;
    try {
      entries = await readdir(folder);
    } catch {
      throw new Error(`The accepted run has no desktop-${target} artifact`);
    }
    if (!entries.includes(name))
      throw new Error(`desktop-${target} does not hold ${name}; found ${entries.join(", ")}`);
    const path = join(folder, name);
    const { size } = await stat(path);
    if (size === 0) throw new Error(`${name} is empty`);
    assets.push({
      target,
      system,
      name,
      path,
      size,
      sha256: await digest(path),
    });
  }
  return assets;
}

export function checksumFile(assets) {
  return assets.map(({ name, sha256 }) => `${sha256}  ${name}\n`).join("");
}

export function checksumTable(assets) {
  return [
    "| File | SHA-256 |",
    "| --- | --- |",
    ...assets.map(({ name, sha256 }) => `| \`${name}\` | \`${sha256}\` |`),
  ].join("\n");
}

// The install section every desktop release starts with. The changes since the previous
// release are written by hand before the draft is published.
export function desktopReleaseBody({ tag, sha, repository, run, assets }) {
  const { version } = versionOf(tag);
  const linux = desktopAssetName(version, "linux-x86_64.AppImage");
  const runUrl = `https://github.com/${repository}/actions/runs/${run}`;
  return `## Install the desktop app (unsigned preview builds)

The files attached to this release are the Code60 desktop app for Windows, macOS and Linux. They were built from the release commit \`${sha.slice(0, 8)}\` by [Desktop packages run ${run}](${runUrl}), which packaged and smoke-tested every target.

These are unsigned preview builds. Windows and macOS warn before running them, and there are no automatic updates yet: to update, download a newer package and install it over the old one. Your data is kept.

Every platform needs [Git](https://git-scm.com/downloads) installed. Code60 creates a Git worktree for each task.

| System | File |
| --- | --- |
${assets.map(({ system, name }) => `| ${system} | \`${name}\` |`).join("\n")}

### Windows

1. Install [Git for Windows](https://git-scm.com/download/win) if you do not have it.
2. Download the \`.exe\` for your PC and run it.
3. Windows shows "Windows protected your PC" because the installer is not signed. Choose **More info**, then **Run anyway**. Do this only for a file you downloaded from this page.
4. The installer needs no administrator rights. It installs for your account only and adds a Start menu entry.

Start Code60 from the Start menu. Closing the window keeps Code60 and your agents running; **Quit Code60** in the tray menu stops it. To uninstall, quit Code60, then use **Settings → Apps → Installed apps**.

### macOS (Apple Silicon)

1. Open the \`.dmg\` and drag Code60 to **Applications**.
2. Open Code60. macOS blocks it the first time, because the app is not notarized by Apple.
3. Open **System Settings → Privacy & Security**, find the message about Code60 and choose **Open Anyway**, then confirm.

There is no build for Intel Macs.

### Linux

\`\`\`sh
chmod +x ${linux}
./${linux}
\`\`\`

Use the \`arm64\` file on an arm64 machine. The app needs a glibc-based distribution; Alpine and other musl-based systems are not supported. If the AppImage reports that FUSE is missing, install your distribution's FUSE 2 package (\`libfuse2\` on Debian and Ubuntu).

### Checksums (SHA-256)

${checksumTable(assets)}

The same checksums are attached as \`${CHECKSUMS}\`.

<!-- Write "What's Changed since the previous release" and the Docker Hub section here, then publish. -->
`;
}
