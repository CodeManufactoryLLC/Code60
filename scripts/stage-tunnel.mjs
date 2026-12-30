import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const version = "2026.12.2";
const hashes = {
  "darwin-arm64": "9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3",
  "linux-x64": "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2",
  "linux-arm64": "4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947",
  "win32-x64": "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264",
};
const cache = fileURLToPath(new URL("../build/desktop/cache/", import.meta.url));
async function verified(name, url, expected, signal) {
  const path = join(cache, version + "-" + name);
  const valid = (bytes) => createHash("sha256").update(bytes).digest("hex") === expected;
  const cached = await readFile(path).catch(() => null);
  if (cached && valid(cached)) return path;
  const integrity = "sha256-" + Buffer.from(expected, "hex").toString("base64");
  const result = await fetch(url, { signal, integrity });
  if (!result.ok || !result.body) throw Error("Failed to download " + name);
  // Publish only verified bytes. Never follow a pre-existing cache link on write.
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await pipeline(result.body, createWriteStream(temporary, { flags: "wx", mode: 0o600 }), {
      signal,
    });
    if (!valid(await readFile(temporary))) throw Error("Checksum mismatch for " + name);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return path;
}

export async function stageTunnel(target, destination, signal = AbortSignal.timeout(120000)) {
  // Windows on ARM uses the x64 build under emulation.
  const native = target === "win32-arm64" ? "win32-x64" : target;
  if (!Object.hasOwn(hashes, native)) throw Error("Unsupported tunnel target");
  const windows = native.startsWith("win32");
  const mac = native.startsWith("darwin");
  const name =
    "cloudflared-" +
    native.replace("win32", "windows").replace("x64", "amd64") +
    (windows ? ".exe" : mac ? ".tgz" : "");
  await mkdir(cache, { recursive: true });
  const archive = await verified(
    name,
    "https://github.com/cloudflare/cloudflared/releases/download/" + version + "/" + name,
    hashes[native],
    signal,
  );
  const license = await verified(
    "cloudflared-LICENSE",
    "https://raw.githubusercontent.com/cloudflare/cloudflared/" + version + "/LICENSE",
    "58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd",
    signal,
  );
  await mkdir(destination, { recursive: true });
  await copyFile(license, join(destination, "LICENSE"));
  const file = join(destination, windows ? "cloudflared.exe" : "cloudflared");
  if (mac)
    await promisify(execFile)("tar", ["-xf", archive, "-C", destination, "cloudflared"], {
      signal,
    });
  else await copyFile(archive, file);
  if (!windows) await chmod(file, 0o755);
}
if (import.meta.main)
  await stageTunnel(
    process.platform + "-" + process.arch,
    fileURLToPath(new URL("../dist/tunnel", import.meta.url)),
  );
