import { readFile } from "node:fs/promises";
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
    expect(config.npmRebuild).toBe(false);
    expect(config.electronVersion).toBe(manifest.devDependencies.electron);
    expect(config.extraResources.map((entry) => entry.to)).toEqual(["node", "icon.png"]);
    expect(typeof config.afterPack).toBe("function");
    // Unsigned builds carry an ad-hoc signature only; real signing belongs to the release phase.
    expect(config.mac).toMatchObject({ identity: "-", hardenedRuntime: false, notarize: false });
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
    expect(linux.electronFuses.resetAdHocDarwinSignature).toBe(false);
  });
});
