import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  BACKEND_NODE,
  builderConfiguration,
  DESKTOP_TARGETS,
  ELECTRON_FUSES,
  nodeArchive,
  parsePackageDesktopArgs,
  RELEASE_FEED,
  updatePolicy,
} from "../scripts/package-desktop.mjs";
import { LINUX_X64_HOST } from "../scripts/package-docker.mjs";
import { nodeRange, platform } from "../src/platform/payload-descriptor.mjs";
import { SCHEMA_VALIDATION_BUDGET_MS } from "./support/budgets.js";

const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const dockerfile = await readFile(new URL("../docker/Dockerfile", import.meta.url), "utf8");
const workflow = (name) =>
  readFile(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");

describe("desktop package", () => {
  it("writes release metadata under one name, whatever the version", () => {
    const configuration = builderConfiguration({
      stage: "/stage",
      output: "/out",
      version: "1.0.0-alpha.3",
      os: "linux",
      formats: ["AppImage"],
      electronVersion: "1.0.0",
    });
    expect(configuration.detectUpdateChannel).toBe(false);
  });

  it("builds exactly the targets that have an adapter and a pinned runtime", () => {
    expect(DESKTOP_TARGETS).toEqual([
      "darwin-arm64",
      "linux-arm64",
      "linux-x64",
      "win32-arm64",
      "win32-x64",
    ]);
    expect(() => nodeArchive("darwin-x64")).toThrow("No desktop package");
    expect(() => nodeArchive("freebsd-x64")).toThrow("No desktop package");
  });

  it("runs the backend on the same pinned Node.js release as the Docker image", () => {
    expect(dockerfile).toContain(`node:${BACKEND_NODE.version}-`);
    for (const target of DESKTOP_TARGETS) {
      const archive = nodeArchive(target);
      // Node.js names its Windows releases `win` and ships them as zip files.
      const file = target.startsWith("win32-")
        ? `node-v${BACKEND_NODE.version}-win-${target.slice("win32-".length)}.zip`
        : `node-v${BACKEND_NODE.version}-${target}.tar.gz`;
      expect(archive.url).toBe(`https://nodejs.org/dist/v${BACKEND_NODE.version}/${file}`);
      expect(archive.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(new Set(Object.values(BACKEND_NODE.sha256)).size).toBe(DESKTOP_TARGETS.length);
  });

  it("names the pinned Node.js release everywhere it is repeated", async () => {
    // A Node.js bump must change every copy; CI builds and checks the packages on this release.
    expect(LINUX_X64_HOST.versions.node).toBe(BACKEND_NODE.version);
    for (const name of ["desktop.yml", "release-desktop.yml"]) {
      const pins = [...(await workflow(name)).matchAll(/node-version: "(\d+\.\d+\.\d+)"/g)];
      expect(pins.length, name).toBeGreaterThan(0);
      for (const [, version] of pins) expect(version, name).toBe(BACKEND_NODE.version);
    }
  });

  it("keeps the payload's Node.js range and its runtime check in step", () => {
    const [, major, minor, below] = /^>=(\d+)\.(\d+)\.\d+ <(\d+)$/.exec(nodeRange) ?? [];
    expect(major, nodeRange).toBeDefined();
    const host = (node) => ({ platform: "darwin", arch: "arm64", versions: { node } });
    expect(platform(host(BACKEND_NODE.version))).toBe("darwin-arm64");
    expect(platform(host(`${major}.${minor}.0`))).toBe("darwin-arm64");
    if (Number(minor) > 0)
      expect(() => platform(host(`${major}.${Number(minor) - 1}.99`))).toThrow(nodeRange);
    expect(() => platform(host(`${below}.0.0`))).toThrow(nodeRange);
  });

  it("turns off every way to run arbitrary code through the packaged shell", () => {
    expect(ELECTRON_FUSES).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      onlyLoadAppFromAsar: true,
      enableEmbeddedAsarIntegrityValidation: true,
      grantFileProtocolExtraPrivileges: false,
    });
  });

  it("builds every package to trust the release feed and, unsigned, nothing else", () => {
    expect(RELEASE_FEED).toEqual({
      provider: "github",
      owner: "CodeManufactoryLLC",
      repo: "Code60",
    });
    expect(updatePolicy()).toEqual({
      feed: RELEASE_FEED,
      metadataKey: null,
      releaseSigned: false,
    });
    expect(parsePackageDesktopArgs([], "/repo")).not.toHaveProperty("policy");
    // The update test names a feed on this computer and the key that signs its metadata.
    const test = parsePackageDesktopArgs(
      [
        "--update-feed",
        "http://127.0.0.1:4010",
        "--update-key",
        "a2V5",
        "--package-version",
        "0.0.1",
        "--formats",
        "AppImage",
      ],
      "/repo",
    );
    expect(test).toMatchObject({
      policy: {
        feed: { provider: "generic", url: "http://127.0.0.1:4010" },
        metadataKey: "a2V5",
      },
      version: "0.0.1",
      formats: ["AppImage"],
    });
    for (const feed of [
      "https://example.com/feed",
      "http://localhost:4010",
      "http://127.0.0.1",
      "http://127.0.0.1:4010/?x=1",
      "http://127.0.0.1:4010@example.com/",
    ])
      expect(() => updatePolicy({ feed }), feed).toThrow("127.0.0.1");
    expect(() => parsePackageDesktopArgs(["--update-feed"], "/repo")).toThrow("requires a value");
  });

  it("packages only the bundled shell, with the backend and Node.js beside it", () => {
    const config = builderConfiguration({
      stage: "/stage",
      output: "/out",
      version: "1.2.3",
      os: "darwin",
      formats: ["dmg", "zip"],
      electronVersion: manifest.devDependencies.electron,
    });
    // The update policy travels inside the application archive, whose integrity is checked.
    expect(config.files).toEqual(["main.js", "package.json", "update-policy.json"]);
    expect(config.asar).toBe(true);
    // Naming the feed makes the tool write release metadata; it never uploads anything.
    expect(config.publish).toEqual([RELEASE_FEED]);
    // No native rebuild for Electron: the backend runs on the bundled Node.js. The `tar` override
    // in package.json relies on this, because node-gyp (reached only through a rebuild) streams
    // into tar.extract(), which tar 8 no longer returns as a Node stream.
    expect(config.npmRebuild).toBe(false);
    expect(config.electronVersion).toBe(manifest.devDependencies.electron);
    // macOS also gets the menu bar template image at 1x and 2x.
    expect(config.extraResources.map((entry) => entry.to)).toEqual([
      "node",
      "icon.png",
      "trayTemplate.png",
      "trayTemplate@2x.png",
    ]);
    expect(typeof config.afterPack).toBe("function");
    // The packaging tool's own signing is skipped; the ad-hoc signature is applied with codesign
    // in afterSign, because the tool's signing library exhausts file handles on the backend tree.
    expect(config.mac).toMatchObject({ identity: null, hardenedRuntime: false, notarize: false });
    expect(typeof config.afterSign).toBe("function");
    expect(config.electronFuses.resetAdHocDarwinSignature).toBe(true);
    const linux = builderConfiguration({
      stage: "/stage",
      output: "/out",
      version: "1.2.3",
      os: "linux",
      formats: ["AppImage", "deb"],
      electronVersion: manifest.devDependencies.electron,
    });
    expect(linux.linux.target).toEqual(["AppImage", "deb"]);
    expect(linux.extraResources.map((entry) => entry.to)).toEqual(["node", "icon.png"]);
    // Each section names formats only when it is the one being built: the tool rejects the others.
    expect(linux.mac.target).toBeUndefined();
    expect(config.mac.target).toEqual(["dmg", "zip"]);
    expect(config.linux.target).toBeUndefined();
    expect(linux.electronFuses.resetAdHocDarwinSignature).toBe(false);
    const windows = builderConfiguration({
      stage: "/stage",
      output: "/out",
      version: "1.2.3",
      os: "win32",
      formats: ["nsis"],
      electronVersion: manifest.devDependencies.electron,
    });
    expect(windows.win.target).toEqual(["nsis"]);
    // Windows gets its own multi-size icon, for the installer, the program and the running app.
    expect(windows.win.icon).toMatch(/icon\.ico$/);
    expect(windows.extraResources.map((entry) => entry.to)).toEqual([
      "node",
      "icon.png",
      "icon.ico",
    ]);
    expect(windows.linux.target).toBeUndefined();
    // A per-user installer that never asks for administrator rights.
    expect(windows.nsis).toMatchObject({ perMachine: false, allowElevation: false });
  });

  it("passes the packaging tool's own schema for every operating system and format", {
    timeout: SCHEMA_VALIDATION_BUDGET_MS,
  }, async () => {
    // The tool validates the whole configuration, including the section for the other operating
    // system, so this catches a mistake that would otherwise only appear on that system's runner.
    const require = createRequire(import.meta.url);
    const { validateConfiguration } = require("app-builder-lib/out/util/config/config.js");
    const { DebugLogger } = require("builder-util");
    for (const [os, formats] of [
      ["darwin", ["dmg", "zip"]],
      ["darwin", ["dir"]],
      ["linux", ["AppImage", "deb"]],
      ["linux", ["dir"]],
      ["win32", ["nsis"]],
      ["win32", ["dir"]],
    ]) {
      const config = builderConfiguration({
        stage: "/stage",
        output: "/out",
        version: "1.2.3",
        os,
        formats,
        electronVersion: manifest.devDependencies.electron,
      });
      await expect(
        validateConfiguration(config, new DebugLogger(false)),
        `${os} ${formats.join("+")}`,
      ).resolves.toBeUndefined();
    }
    const wrong = builderConfiguration({
      stage: "/stage",
      output: "/out",
      version: "1.2.3",
      os: "linux",
      formats: ["AppImage"],
      electronVersion: manifest.devDependencies.electron,
    });
    wrong.mac.target = ["AppImage"];
    await expect(validateConfiguration(wrong, new DebugLogger(false))).rejects.toThrow();
  });
});
