import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  BACKEND_NODE,
  builderConfiguration,
  DESKTOP_TARGETS,
  ELECTRON_FUSES,
  nodeArchive,
} from "../scripts/package-desktop.mjs";

const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const dockerfile = await readFile(new URL("../docker/Dockerfile", import.meta.url), "utf8");

describe("desktop package", () => {
  it("builds exactly the targets that have an adapter and a pinned runtime", () => {
    expect(DESKTOP_TARGETS).toEqual(["darwin-arm64", "linux-arm64", "linux-x64"]);
    expect(() => nodeArchive("darwin-x64")).toThrow("No desktop package");
    expect(() => nodeArchive("win32-x64")).toThrow("No desktop package");
  });

  it("runs the backend on the same pinned Node.js release as the Docker image", () => {
    expect(dockerfile).toContain(`node:${BACKEND_NODE.version}-`);
    for (const target of DESKTOP_TARGETS) {
      const archive = nodeArchive(target);
      expect(archive.url).toBe(
        `https://nodejs.org/dist/v${BACKEND_NODE.version}/node-v${BACKEND_NODE.version}-${target}.tar.gz`,
      );
      expect(archive.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(new Set(Object.values(BACKEND_NODE.sha256)).size).toBe(DESKTOP_TARGETS.length);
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

  it("packages only the bundled shell, with the backend and Node.js beside it", () => {
    const config = builderConfiguration({
      stage: "/stage",
      output: "/out",
      version: "1.2.3",
      os: "darwin",
      formats: ["dmg", "zip"],
      electronVersion: manifest.devDependencies.electron,
    });
    expect(config.files).toEqual(["main.js", "package.json"]);
    expect(config.asar).toBe(true);
    expect(config.publish).toBeNull();
    // No native rebuild for Electron: the backend runs on the bundled Node.js. The `tar` override
    // in package.json relies on this, because node-gyp (reached only through a rebuild) streams
    // into tar.extract(), which tar 8 no longer returns as a Node stream.
    expect(config.npmRebuild).toBe(false);
    expect(config.electronVersion).toBe(manifest.devDependencies.electron);
    expect(config.extraResources.map((entry) => entry.to)).toEqual(["node", "icon.png"]);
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
    // Each section names formats only when it is the one being built: the tool rejects the others.
    expect(linux.mac.target).toBeUndefined();
    expect(config.mac.target).toEqual(["dmg", "zip"]);
    expect(config.linux.target).toBeUndefined();
    expect(linux.electronFuses.resetAdHocDarwinSignature).toBe(false);
  });

  it("passes the packaging tool's own schema for every operating system and format", async () => {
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
