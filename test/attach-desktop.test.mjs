import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { digest } from "../scripts/release/common.mjs";
import {
  acceptedDesktopRun,
  checksumFile,
  collectDesktopAssets,
  DESKTOP_TARGETS,
  desktopAssetName,
  desktopReleaseBody,
} from "../scripts/release/desktop-assets.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const TAG = "v1.2.3-alpha.4";
const VERSION = "1.2.3-alpha.4";
const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function downloaded({ skip, rename } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "code60-attach-desktop-"));
  directories.push(directory);
  for (const { target, file } of DESKTOP_TARGETS) {
    if (target === skip) continue;
    const folder = join(directory, `desktop-${target}`);
    await mkdir(folder, { recursive: true });
    const name =
      target === rename ? desktopAssetName("9.9.9", file) : desktopAssetName(VERSION, file);
    await writeFile(join(folder, name), `installer for ${target}`);
  }
  // The macOS artifact also carries the update zip, which is not attached.
  await writeFile(
    join(directory, "desktop-darwin-arm64", `Code60-${VERSION}-mac-arm64.zip`),
    "zip",
  );
  return directory;
}

describe("the Desktop packages run a release accepts", () => {
  const run = {
    id: 10,
    path: ".github/workflows/desktop.yml",
    head_branch: "main",
    head_sha: SHA,
    event: "push",
    status: "completed",
    conclusion: "success",
  };

  it("takes the newest full run of the release commit on main that passed", () => {
    const nightly = { ...run, id: 12, event: "schedule" };
    expect(acceptedDesktopRun([run, nightly], SHA).id).toBe(12);
  });

  it("refuses runs of another commit, branch or workflow, narrowed runs and unfinished runs", () => {
    for (const patch of [
      { head_sha: "f".repeat(40) },
      { head_branch: "next/1.1" },
      { path: ".github/workflows/ci.yml" },
      { event: "workflow_dispatch" },
      { status: "in_progress", conclusion: null },
      { conclusion: "cancelled" },
      { conclusion: "failure" },
    ])
      expect(() => acceptedDesktopRun([{ ...run, ...patch }], SHA)).toThrow(
        /Rerun the failed jobs/,
      );
  });
});

describe("the packages attached to a release", () => {
  it("takes exactly the five installers for the tag's version, in release page order", async () => {
    const directory = await downloaded();
    const assets = await collectDesktopAssets(directory, TAG);
    expect(assets.map((asset) => asset.name)).toEqual([
      `Code60-${VERSION}-win-x64.exe`,
      `Code60-${VERSION}-win-arm64.exe`,
      `Code60-${VERSION}-mac-arm64.dmg`,
      `Code60-${VERSION}-linux-x86_64.AppImage`,
      `Code60-${VERSION}-linux-arm64.AppImage`,
    ]);
    expect(assets[0].sha256).toBe(await digest(assets[0].path));
    expect(checksumFile(assets).split("\n")[0]).toBe(
      `${assets[0].sha256}  Code60-${VERSION}-win-x64.exe`,
    );
  });

  it("refuses a missing artifact and an installer for another version", async () => {
    await expect(
      collectDesktopAssets(await downloaded({ skip: "win32-arm64" }), TAG),
    ).rejects.toThrow("no desktop-win32-arm64 artifact");
    await expect(
      collectDesktopAssets(await downloaded({ rename: "linux-x64" }), TAG),
    ).rejects.toThrow(`does not hold Code60-${VERSION}-linux-x86_64.AppImage`);
  });

  it("writes an install section that names each file, its checksum and the accepted run", async () => {
    const assets = await collectDesktopAssets(await downloaded(), TAG);
    const body = desktopReleaseBody({
      tag: TAG,
      sha: SHA,
      repository: "owner/repo",
      run: "77",
      assets,
    });
    expect(body).toContain("built from the release commit `01234567`");
    expect(body).toContain("(https://github.com/owner/repo/actions/runs/77)");
    for (const { name, sha256 } of assets)
      expect(body).toContain(`| \`${name}\` | \`${sha256}\` |`);
    expect(body).toContain(`chmod +x Code60-${VERSION}-linux-x86_64.AppImage`);
    expect(body).not.toContain(String.fromCodePoint(0x2014));
    expect(body).not.toContain(" -- ");
  });
});

const text = await readFile(
  new URL("../.github/workflows/attach-desktop.yml", import.meta.url),
  "utf8",
);
const workflow = parse(text);
const { attach } = workflow.jobs;

describe("the Attach desktop packages workflow", () => {
  it("runs only by hand from main, one tag at a time, and never cancels an attach in progress", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(attach.if).toBe("github.ref == 'refs/heads/main'");
    expect(workflow.concurrency).toEqual({
      group: "attach-desktop-${{ inputs.tag }}",
      "cancel-in-progress": false,
    });
  });

  it("reads by default and writes releases only in the attach job", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(attach.permissions).toEqual({ contents: "write", actions: "read" });
    expect(attach["runs-on"]).toBe("ubuntu-24.04");
    expect(attach.steps[0].with["persist-credentials"]).toBe(false);
  });

  it("validates the tag before it looks for packages, and passes inputs only through env", () => {
    const runs = attach.steps.filter((step) => step.run).map((step) => step.run.trim());
    expect(runs[0]).toBe("node scripts/release/preflight.mjs");
    expect(runs[1]).toBe("node scripts/release/attach-desktop.mjs find");
    expect(runs.at(-1)).toBe("node scripts/release/attach-desktop.mjs attach");
    for (const run of runs) expect(run).not.toContain("${{");
    for (const { target } of DESKTOP_TARGETS) expect(runs[2]).toContain(`-n desktop-${target}`);
    expect(text).not.toMatch(/\$\{\{\s*secrets\./);
  });
});
