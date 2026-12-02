import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { manifestName, updateManifest, writeUpdateManifest } from "../scripts/update-manifest.mjs";
import { manifestName as shellManifestName, verifyManifest } from "../src/shell/updater.ts";

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function release(files) {
  const directory = await mkdtemp(join(tmpdir(), "code60-update-manifest-"));
  directories.push(directory);
  for (const [name, content] of Object.entries(files))
    await writeFile(join(directory, name), content);
  return directory;
}
const publicKey = (pair) =>
  pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");

describe("signed release metadata (SEC-4.4.5)", () => {
  it("lists every package with its SHA-512 and nothing else", async () => {
    const directory = await release({
      "Code60-1.2.3-linux-x86_64.AppImage": "appimage",
      "Code60-1.2.3-linux-amd64.deb": "deb",
      "latest-linux.yml": "version: 1.2.3",
      "builder-debug.yml": "x",
    });
    const manifest = await updateManifest(directory, "1.2.3");
    expect(manifest.version).toBe("1.2.3");
    expect(manifest.files.map((file) => file.name)).toEqual([
      "Code60-1.2.3-linux-amd64.deb",
      "Code60-1.2.3-linux-x86_64.AppImage",
    ]);
    for (const file of manifest.files) expect(file.sha512).toMatch(/^[A-Za-z0-9+/]{86}==$/);
    await expect(updateManifest(directory, "1.2")).rejects.toThrow("Not a release version");
    expect((await updateManifest(directory, "1.0.0-alpha.3")).version).toBe("1.0.0-alpha.3");
    await expect(updateManifest(await release({ "notes.txt": "x" }), "1.2.3")).rejects.toThrow(
      "No package",
    );
  });

  it("writes metadata the shell accepts under the release key and refuses under any other", async () => {
    const pair = generateKeyPairSync("ed25519");
    const directory = await release({ "Code60-1.2.3-linux-x86_64.AppImage": "appimage" });
    const written = await writeUpdateManifest(directory, {
      os: "linux",
      arch: "x64",
      version: "1.2.3",
      privateKey: pair.privateKey.export({ format: "pem", type: "pkcs8" }),
    });
    // The packaging script and the shell agree on the file's name.
    expect(manifestName("linux", "x64")).toBe(shellManifestName("linux", "x64"));
    expect(written.manifest).toBe(join(directory, "update-linux-x64.json"));
    const body = await readFile(written.manifest);
    const signature = await readFile(written.signature, "utf8");
    expect(verifyManifest(body, signature, publicKey(pair))).toEqual(
      await updateManifest(directory, "1.2.3"),
    );
    expect(verifyManifest(body, signature, publicKey(generateKeyPairSync("ed25519")))).toBeNull();
    expect(
      verifyManifest(Buffer.concat([body, Buffer.from(" ")]), signature, publicKey(pair)),
    ).toBeNull();
  });

  it("signs only with an Ed25519 key", async () => {
    const directory = await release({ "Code60-1.2.3-linux-x86_64.AppImage": "appimage" });
    await expect(
      writeUpdateManifest(directory, {
        os: "linux",
        arch: "x64",
        version: "1.2.3",
        privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
      }),
    ).rejects.toThrow("Ed25519");
  });
});
