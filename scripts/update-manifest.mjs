// Signed release metadata for the desktop updater (SEC-4.4.5, KB-ARCH-011 section 2.3). One small
// file per target lists the version and the SHA-512 of every package in a release, with an
// Ed25519 signature beside it. A Linux AppImage downloads an update only when the package it is
// about to fetch is listed here, under a signature made by the key the running app was built with.
import { createHash, createPrivateKey, sign } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

/** The package formats a release carries. */
const PACKAGE = /\.(?:AppImage|deb|dmg|zip|exe)$/;

async function sha512(path) {
  const hash = createHash("sha512");
  await pipeline(createReadStream(path), hash);
  return hash.digest("base64");
}

/** The metadata for the packages in `directory`, in a stable order. */
export async function updateManifest(directory, version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version))
    throw new Error(`Not a release version: ${version}`);
  const names = (await readdir(directory)).filter((name) => PACKAGE.test(name)).sort();
  if (names.length === 0) throw new Error(`No package to describe in ${directory}`);
  const files = [];
  for (const name of names) files.push({ name, sha512: await sha512(join(directory, name)) });
  return { version, files };
}

/** The file name the updater asks the feed for; the same rule as `manifestName` in the shell. */
export const manifestName = (os, arch) => `update-${os}-${arch}.json`;

/**
 * Writes the metadata and its signature beside the packages. `privateKey` is an Ed25519 key, as a
 * key object or PEM text; it is used here and never written anywhere.
 */
export async function writeUpdateManifest(directory, { os, arch, version, privateKey }) {
  const key = typeof privateKey === "string" ? createPrivateKey(privateKey) : privateKey;
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Release metadata needs an Ed25519 key");
  const body = Buffer.from(
    `${JSON.stringify(await updateManifest(directory, version), null, 2)}\n`,
  );
  const name = manifestName(os, arch);
  await writeFile(join(directory, name), body);
  await writeFile(join(directory, `${name}.sig`), `${sign(null, body, key).toString("base64")}\n`);
  return { manifest: join(directory, name), signature: join(directory, `${name}.sig`) };
}
