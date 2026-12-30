import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  readSync,
  readdirSync,
  statfsSync,
  symlinkSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";

const BUNDLE_FORMAT = 1;
export const roots = { home: "/home/node", projects: "/workspaces" };
const state = ".local/state/code60";
const include = [".config/code60", ".local/share/code60", state];
const omit = [
  ".local/share/code60/providers",
  ...[
    ".live",
    "github",
    "mcp-authentication",
    "mcp-runtime",
    "browser-npm-cache",
    "dev-telemetry",
  ].map((name) => state + "/" + name),
];
export const exclusions = [
  ...omit,
  state + "/gateway except settings.json",
  "volume markers and operator control records",
  "other home files including Git identity, keychains, SSH and provider logins",
  "external databases, remotes, Git LFS servers, tools, TLS, DNS and environment secrets",
];
const marker = ".code60-volume.json";
const under = (path, root) => path === root || path.startsWith(root + "/");
function allowed(root, name) {
  if (under(name, marker)) return false;
  if (root === "projects") return true;
  if (under(name, state + "/gateway"))
    return [state + "/gateway", state + "/gateway/settings.json"].includes(name);
  return (
    include.some((path) => under(name, path) || under(path, name)) &&
    !omit.some((path) => under(name, path))
  );
}

export function check(
  condition,
  message = "Invalid or damaged bundle. Use the original image and a verified backup.",
) {
  if (!condition) throw new Error(message);
}
export function capacity(path, bytes = 0, count = 0) {
  const fs = statfsSync(path);
  check(
    fs.bavail * fs.bsize >= bytes + 16 * 1024 ** 2 && (!fs.files || fs.ffree > count + 32),
    "Insufficient storage. Expand the volume and retry.",
  );
  return fs.type + ":" + lstatSync(path).dev;
}
const limit = 60 * 1024 ** 3;
const manifestLimit = 64 * 1024 ** 2;
const buffer = Buffer.alloc(1024 ** 2);
function read(fd, size, offset) {
  const bytes = size <= buffer.length ? buffer.subarray(0, size) : Buffer.alloc(size);
  for (let pos = 0; pos < size; ) {
    const n = readSync(fd, bytes, pos, size - pos, offset + pos);
    check(n > 0);
    pos += n;
  }
  return bytes;
}
function write(fd, bytes) {
  for (let pos = 0; pos < bytes.length; ) {
    const n = writeSync(fd, bytes, pos);
    check(n > 0, "Write failed. Check free disk space.");
    pos += n;
  }
}
function chunks(size, next) {
  const hash = createHash("sha256");
  for (let offset = 0; offset < size; offset += buffer.length) {
    hash.update(next(Math.min(buffer.length, size - offset), offset));
  }
  return hash.digest("hex");
}
// Inspect the same descriptor we read. A swapped symlink or FIFO must never
// redirect or block a backup or restore.
export function openSource(path) {
  return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
}
function fileHash(path, size, emit) {
  const fd = openSource(path);
  try {
    const info = fstatSync(fd);
    check(info.isFile() && info.size === size);
    return chunks(size, (length, offset) => {
      const bytes = read(fd, length, offset);
      emit?.(bytes);
      return bytes;
    });
  } finally {
    closeSync(fd);
  }
}

// Validate the entire tree before writing a single member. Parents must precede
// children and must be real directories, never previously restored links.
function validate(manifest, installing) {
  const seen = new Map();
  const needed = new Map();
  let size = 0;
  check(Array.isArray(manifest.entries));
  for (const { root, name, type, mode, length, sha256, target } of manifest.entries) {
    check(
      Object.hasOwn(roots, root) &&
        typeof name === "string" &&
        !name.includes("\0") &&
        !name.includes("\\") &&
        name.split("/").every((part) => part && part !== "." && part !== "..") &&
        allowed(root, name),
    );
    const path = join(roots[root], name);
    check(
      !seen.has(path) && (dirname(path) === roots[root] || seen.get(dirname(path)) === "directory"),
    );
    check(Number.isInteger(mode) && mode >= 0 && mode <= 0o777);
    const allocation = needed.get(root) ?? { bytes: 0, count: 0 };
    allocation.count++;
    allocation.bytes += 4096;
    if (type === "file") {
      check(Number.isSafeInteger(length) && length >= 0 && /^[a-f0-9]{64}$/.test(sha256));
      size += length;
      allocation.bytes += length;
    } else if (type === "link") {
      check(
        typeof target === "string" &&
          target &&
          !target.includes("\0") &&
          !target.startsWith("/") &&
          under(resolve(dirname(path), target), roots[root]),
        "Unsafe or external symbolic link. Resolve before exporting.",
      );
    } else check(type === "directory");
    seen.set(path, type);
    needed.set(root, allocation);
  }
  check(
    size <= limit && seen.get("/home/node/.local/share/code60/databases/default.sqlite") === "file",
    "Missing default database or archive exceeds the 60 GiB limit.",
  );
  if (installing) {
    const filesystems = new Map();
    for (const [root, { bytes, count }] of needed) {
      const fs = capacity(roots[root]);
      const prior = filesystems.get(fs) ?? { bytes: 0, count: 0 };
      prior.bytes += bytes;
      prior.count += count;
      capacity(roots[root], prior.bytes, prior.count);
      filesystems.set(fs, prior);
    }
  }
  return size;
}
export function inventory(metadata, hash = true) {
  const entries = [];
  function walk(root, dir) {
    for (const file of readdirSync(join(roots[root], dir)).sort()) {
      const name = join(dir, file);
      if (!allowed(root, name)) continue;
      const path = join(roots[root], name);
      const info = lstatSync(path);
      const member = { root, name, mode: info.mode & 0o777 };
      if (info.isDirectory()) {
        entries.push({ ...member, type: "directory" });
        walk(root, name);
      } else if (info.isSymbolicLink()) {
        entries.push({ ...member, type: "link", target: readlinkSync(path) });
      } else {
        check(info.isFile(), "Unsupported special file in storage. Stop other writers first.");
        entries.push({
          ...member,
          type: "file",
          length: info.size,
          sha256: hash ? fileHash(path, info.size) : "0".repeat(64),
        });
      }
    }
  }
  for (const root of Object.keys(roots)) walk(root, "");
  const manifest = { version: BUNDLE_FORMAT, ...metadata, roots, exclusions, entries };
  validate(manifest, false);
  return manifest;
}

export function pack(path, key, manifest) {
  const bytes = Buffer.from(JSON.stringify(manifest));
  check(bytes.length <= manifestLimit, "Inventory exceeds 64 MiB.");
  const header = randomBytes(16);
  header.writeUInt32BE(bytes.length);
  const cipher = createCipheriv("aes-256-gcm", key, header.subarray(4));
  cipher.setAAD(header);
  const fd = openSync(path, "wx", 0o600);
  try {
    const emit = (chunk) => write(fd, cipher.update(chunk));
    write(fd, header);
    emit(bytes);
    for (const entry of manifest.entries)
      if (entry.type === "file")
        check(fileHash(join(roots[entry.root], entry.name), entry.length, emit) === entry.sha256);
    write(fd, cipher.final());
    write(fd, cipher.getAuthTag());
    fsyncSync(fd);
  } catch (error) {
    unlinkSync(path);
    throw error;
  } finally {
    closeSync(fd);
  }
}

export function unpack(path, key, accept, install = false) {
  const fd = openSource(path);
  try {
    const info = fstatSync(fd);
    check(info.isFile() && info.size >= 32 && info.size <= limit + manifestLimit + 32);
    // Authenticate before parsing any names. Recheck every digest and the tag
    // during extraction in case the transfer media changed between passes.
    const header = Buffer.from(read(fd, 16, 0));
    const length = header.readUInt32BE();
    check(length <= manifestLimit && length <= info.size - 32);
    const tag = Buffer.from(read(fd, 16, info.size - 16));
    function reader() {
      const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(4));
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      let offset = 16;
      return {
        take(size) {
          const data = decipher.update(read(fd, size, offset));
          offset += size;
          return data;
        },
        finish() {
          check(offset === info.size - 16);
          decipher.final();
        },
      };
    }
    const stream = reader();
    const raw = stream.take(length);
    chunks(info.size - length - 32, (n) => stream.take(n));
    try {
      stream.finish();
    } catch {
      throw Error("Authentication failed. Check the key and integrity of the original backup.");
    }
    const manifest = JSON.parse(raw);
    check(
      manifest.version === BUNDLE_FORMAT &&
        JSON.stringify(manifest.roots) === JSON.stringify(roots),
    );
    accept(manifest);
    check(validate(manifest, install) === info.size - length - 32);
    const data = reader();
    check(data.take(length).equals(raw));
    for (const entry of manifest.entries) {
      const out = join(roots[entry.root], entry.name);
      if (entry.type === "file") {
        const file = install ? openSync(out, "wx", entry.mode) : undefined;
        try {
          check(
            chunks(entry.length, (n) => {
              const chunk = data.take(n);
              if (install) write(file, chunk);
              return chunk;
            }) === entry.sha256,
          );
          if (install) fsyncSync(file);
        } finally {
          if (install) closeSync(file);
        }
      } else if (install && entry.type === "directory") {
        if (out !== "/home/node/.local") mkdirSync(out, { mode: entry.mode | 0o700 });
      } else if (install) symlinkSync(entry.target, out);
    }
    data.finish();
    return manifest;
  } finally {
    closeSync(fd);
  }
}
