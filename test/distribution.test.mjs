import { createReadStream } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquirePayload, releaseTransport, sha256 } from "../scripts/distribution/acquire.mjs";
import { extractArchive, writeArchive } from "../scripts/distribution/archive.mjs";
import {
  descriptor,
  descriptorPair,
  limits,
  nodeRange,
  platform,
} from "../scripts/distribution/descriptor.mjs";
import {
  backendImports,
  checkoutNotices,
  copyApplication,
  importedPackages,
  inventory,
  inventoryDirectories,
  lockedRuntimePackages,
  nativeAllowed,
  pruneNative,
  pruneToRuntime,
  runtimeInstall,
  runtimePackages,
} from "../scripts/distribution/policy.mjs";

const directories = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const root of directories.splice(0)) await rm(root, { recursive: true, force: true });
});
async function temp() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "code60 distribution spaces ")));
  directories.push(root);
  return root;
}
const host = {
  platform: "linux",
  arch: "x64",
  versions: { node: "24.22.0" },
  report: { getReport: () => ({ header: { glibcVersionRuntime: "2.36" } }) },
};
function value(os = "linux", arch = "x64") {
  const name = `code60-0.4.1-${os}-${arch}.tar.gz`;
  return {
    schemaVersion: 1,
    version: "0.4.1",
    commit: "a".repeat(40),
    dirty: false,
    os,
    arch,
    runtime: { node: nodeRange, libc: os === "linux" ? "glibc" : null },
    archive: {
      name,
      size: 100,
      sha256: "1".repeat(64),
      url: `https://github.com/CodeManufactoryLLC/Code60/releases/download/v0.4.1/${name}`,
    },
  };
}
async function fixture(os = "linux", arch = "x64") {
  const parent = await temp();
  const root = join(parent, "source");
  await mkdir(root);
  for (const path of [
    "dist/management/main.js",
    "dist/gateway/main.js",
    "dist/renderer/index.html",
    "dist/renderer/assets/index.js",
    "dist/renderer/assets/index.css",
    ...[
      "config.json",
      "tokenizer.json",
      "tokenizer_config.json",
      "special_tokens_map.json",
      "README.md",
    ].map((name) => `models/jinaai/jina-embeddings-v2-base-code/${name}`),
    "dist/licenses/models/provenance.json",
    "models/provenance.json",
    "models/jinaai/jina-embeddings-v2-base-code/onnx/model_quantized.onnx",
    "node_modules/onnxruntime-node/package.json",
    "node_modules/@agentclientprotocol/sdk/package.json",
    "package-lock.json",
    "LICENSE",
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), "synthetic fixture");
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "code60", version: "0.4.1" }));
  await writeFile(
    join(root, "dist/renderer/index.html"),
    '<script src="./assets/index.js"></script><link href="./assets/index.css">',
  );
  const expected = value(os, arch);
  const pack = async (includeDirectories = false) => {
    await rm(join(root, "payload.json"), { force: true });
    await writeFile(
      join(root, "payload.json"),
      JSON.stringify({
        ...expected,
        lockfileSha256: await sha256(join(root, "package-lock.json")),
        files: await inventory(root),
        ...(includeDirectories ? { directories: await inventoryDirectories(root) } : {}),
      }),
    );
    const archive = join(parent, expected.archive.name);
    await rm(archive, { force: true });
    await writeArchive(root, archive);
    expected.archive.size = (await stat(archive)).size;
    expected.archive.sha256 = await sha256(archive);
    return archive;
  };
  const archive = await pack();
  return { parent, root, expected, archive, pack, transport: () => createReadStream(archive) };
}
function rawEntry(path, { type = "0", link = "", mode = 0o644, content = "" } = {}) {
  const h = Buffer.alloc(512);
  h.write(path, 0, 100);
  h.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, 8);
  h.write("0000000\0", 108, 8);
  h.write("0000000\0", 116, 8);
  h.write(`${Buffer.byteLength(content).toString(8).padStart(11, "0")}\0`, 124, 12);
  h.fill(32, 148, 156);
  h.write(type, 156, 1);
  h.write(link, 157, 100);
  h.write("ustar\0", 257, 6);
  h.write("00", 263, 2);
  h.write(
    `${h
      .reduce((a, b) => a + b, 0)
      .toString(8)
      .padStart(6, "0")}\0 `,
    148,
    8,
  );
  return Buffer.concat([
    h,
    Buffer.from(content),
    Buffer.alloc((512 - (Buffer.byteLength(content) % 512)) % 512),
  ]);
}
async function extractRaw(parts, options) {
  const root = await temp();
  const archive = join(root, "test.gz");
  await writeFile(archive, gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)])));
  return extractArchive(archive, join(root, "out"), join(root, "tar"), options);
}

it("records and verifies empty directory ownership without following symbolic directory links", async () => {
  const f = await fixture();
  await mkdir(join(f.root, "node_modules/native/empty platform"), { recursive: true });
  await symlink("native", join(f.root, "node_modules/link"));
  const directories = await inventoryDirectories(f.root);
  expect(directories).toContain("node_modules/native/empty platform");
  expect(directories.some((path) => path.startsWith("node_modules/link"))).toBe(false);
  await f.pack(true);
  const result = await acquirePayload(f.expected, {
    parent: f.parent,
    host,
    transport: f.transport,
  });
  expect((await stat(join(result.root, "node_modules/native/empty platform"))).isDirectory()).toBe(
    true,
  );
});

it.each(["missing", "extra", "duplicate", "unsafe", "wrong-type"])(
  "rejects %s directory metadata before accepting a payload",
  async (fault) => {
    const f = await fixture();
    await mkdir(join(f.root, "node_modules/native-empty"), { recursive: true });
    await f.pack(true);
    const path = join(f.root, "payload.json"),
      data = JSON.parse(await readFile(path, "utf8"));
    if (fault === "missing") data.directories.pop();
    if (fault === "extra") data.directories.push("unrecorded-empty");
    if (fault === "duplicate") data.directories[1] = data.directories[0];
    if (fault === "unsafe") data.directories[0] = "../../outside";
    if (fault === "wrong-type") data.directories = {};
    await writeFile(path, JSON.stringify(data));
    await rm(f.archive);
    await writeArchive(f.root, f.archive);
    f.expected.archive.size = (await stat(f.archive)).size;
    f.expected.archive.sha256 = await sha256(f.archive);
    await expect(
      acquirePayload(f.expected, { parent: f.parent, host, transport: f.transport }),
    ).rejects.toThrow("directory inventory mismatch");
    expect((await readdir(f.parent)).filter((name) => name.startsWith(".code60-payload-"))).toEqual(
      [],
    );
  },
);
describe("distribution identities", () => {
  it("requires matching exact platform descriptors and canonical fixed release URLs", () => {
    const linux = value();
    const mac = value("darwin", "arm64");
    expect(descriptorPair([linux, mac], "0.4.1")).toHaveProperty("linux-x64");
    for (const bad of [
      undefined,
      { ...linux, schemaVersion: 2 },
      { ...linux, version: "../1" },
      { ...linux, commit: "bad" },
      { ...linux, dirty: null },
      { ...linux, arch: "riscv64" },
      { ...linux, os: "darwin", arch: "x64" },
      { ...linux, runtime: { node: ">=24" } },
      { ...linux, archive: { ...linux.archive, size: limits.download + 1 } },
      { ...linux, archive: { ...linux.archive, url: "https://example.com/payload" } },
    ])
      expect(() => descriptor(bad)).toThrow();
    expect(() => descriptorPair([linux], "0.4.1")).toThrow();
    expect(() => descriptorPair([linux, linux], "0.4.1")).toThrow();
    expect(() => descriptorPair([linux, { ...mac, commit: "b".repeat(40) }], "0.4.1")).toThrow();
    expect(() => descriptorPair([linux, { ...mac, dirty: true }], "0.4.1")).toThrow();
  });
  it("rejects unsupported architectures, Node versions and musl", () => {
    expect(platform(host)).toBe("linux-x64");
    expect(platform({ ...host, arch: "arm64" })).toBe("linux-arm64");
    // Windows has payload targets; it needs no C library check.
    const windows = { ...host, platform: "win32", report: { getReport: () => ({ header: {} }) } };
    expect(platform(windows)).toBe("win32-x64");
    expect(platform({ ...windows, arch: "arm64" })).toBe("win32-arm64");
    for (const patch of [
      { arch: "riscv64" },
      { platform: "darwin", arch: "x64" },
      { platform: "win32", arch: "ia32" },
      { platform: "freebsd" },
      { versions: { node: "24.21.0" } },
      { versions: { node: "25.0.0" } },
      { report: { getReport: () => ({ header: {} }) } },
    ])
      expect(() => platform({ ...host, ...patch })).toThrow();
  });
  it("prunes only audited foreign native/cache paths", async () => {
    const root = await temp();
    for (const path of [
      "onnxruntime-node/bin/napi-v6/linux/x64/cpu.node",
      "onnxruntime-node/bin/napi-v6/darwin/arm64/cpu.node",
      ".cache/file",
    ]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), "fixture");
    }
    await pruneNative(root, "linux", "x64");
    expect(
      await readFile(join(root, "onnxruntime-node/bin/napi-v6/linux/x64/cpu.node"), "utf8"),
    ).toBe("fixture");
    await expect(
      stat(join(root, "onnxruntime-node/bin/napi-v6/darwin/arm64/cpu.node")),
    ).rejects.toThrow();
    expect(nativeAllowed("sharp/lib/index.js", "linux", "x64")).toBe(true);
  });
});
describe("application files", () => {
  it("copies the application and embedding model but never the Laya decision model", async () => {
    const root = await temp();
    const application = join(await temp(), "application");
    for (const path of [
      "dist/gateway/main.js",
      "models/provenance.json",
      "models/jinaai/jina-embeddings-v2-base-code/onnx/model_quantized.onnx",
      "models/desplega/laya-onnx/english/fp32/encoder.onnx",
      "models/desplega-other/kept.json",
      "mcp.default.json",
      "LICENSE",
      "NOTICE",
      "TRADEMARKS.md",
    ]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), "fixture");
    }
    await copyApplication(root, application);
    expect((await inventory(application)).map((entry) => entry.path).sort()).toEqual([
      "LICENSE",
      "NOTICE",
      "TRADEMARKS.md",
      "dist/gateway/main.js",
      "mcp.default.json",
      "models/desplega-other/kept.json",
      "models/jinaai/jina-embeddings-v2-base-code/onnx/model_quantized.onnx",
      "models/provenance.json",
    ]);
    await expect(stat(join(application, "models/desplega"))).rejects.toThrow();
  });
});

describe("runtime-only dependencies", () => {
  async function staged() {
    const root = await temp();
    const files = {
      "dist/gateway/main.js": [
        'import { z } from "zod";',
        'import "node:fs";',
        'import path from "path";',
        'await import("@scope/server/sub.js");',
        "throw new Error('read from \"unsafe or invalid record\"');",
      ].join("\n"),
      "dist/renderer/assets/index.js": 'import "interface-kit";',
      "dist/shell/main.js": 'import { app } from "electron";',
      "node_modules/zod/package.json": "{}",
      "node_modules/zod/index.js": "",
      "node_modules/zod/index.d.ts": "",
      "node_modules/zod/index.js.map": "",
      "node_modules/zod/LICENSE": "",
      "node_modules/@scope/server/package.json": JSON.stringify({
        dependencies: { helper: "1" },
        optionalDependencies: { "not-installed": "1" },
        peerDependencies: { peer: "1" },
      }),
      "node_modules/@scope/server/node_modules/helper/package.json": "{}",
      "node_modules/@scope/server/node_modules/unused/package.json": "{}",
      "node_modules/helper/package.json": "{}",
      "node_modules/peer/package.json": "{}",
      "node_modules/peer/types.d.mts": "",
      "node_modules/interface-kit/package.json": "{}",
      "node_modules/interface-kit/icons/a.js": "",
      "node_modules/@fonts/plex/package.json": "{}",
      "node_modules/.bin/tool": "",
      "node_modules/.package-lock.json": "{}",
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    return root;
  }
  const listed = async (root) =>
    (await readdir(join(root, "node_modules"), { recursive: true }))
      .map((path) => path.split(sep).join("/"))
      .sort();

  it("reads package names from imports and ignores Node's own modules and prose", () => {
    expect([
      ...importedPackages(
        [
          'import a from "@scope/name/deep.js";',
          "export * from 'plain';",
          'require("req"); require.resolve("res/x"); import("dyn"); import "side";',
          'import fs from "node:fs"; import p from "path"; import r from "./relative.js";',
          "const text = 'from \"two words\"';",
        ].join("\n"),
      ),
    ]).toEqual(["@scope/name", "plain", "req", "res", "dyn", "side"]);
  });

  it("keeps what the backend imports and what those packages depend on", async () => {
    const root = await staged();
    const kept = [...(await runtimePackages(root))]
      .map((path) =>
        path
          .slice(root.length + 1)
          .split(sep)
          .join("/"),
      )
      .sort();
    expect(kept).toEqual([
      "node_modules/@scope/server",
      "node_modules/@scope/server/node_modules/helper",
      "node_modules/peer",
      "node_modules/zod",
    ]);
  });

  it("removes interface-only packages, command shims, declarations and source maps", async () => {
    const root = await staged();
    expect(await pruneToRuntime(root)).toEqual({ kept: 4, packages: 4, files: 3 });
    expect(await listed(root)).toEqual([
      ".package-lock.json",
      "@scope",
      "@scope/server",
      "@scope/server/node_modules",
      "@scope/server/node_modules/helper",
      "@scope/server/node_modules/helper/package.json",
      "@scope/server/package.json",
      "peer",
      "peer/package.json",
      "zod",
      "zod/LICENSE",
      "zod/index.js",
      "zod/package.json",
    ]);
  });

  it("refuses to prune when the backend's imports cannot be found", async () => {
    const root = await staged();
    await writeFile(join(root, "dist/gateway/main.js"), "export {};");
    await expect(pruneToRuntime(root)).rejects.toThrow("refusing to prune");
    expect(await listed(root)).toContain("interface-kit/package.json");
  });

  // The same tree as `staged`, as a lockfile describes it, with a development tool beside it.
  const locked = () => ({
    name: "app",
    version: "1.0.0",
    lockfileVersion: 3,
    packages: {
      "": { name: "app", version: "1.0.0" },
      "node_modules/zod": { version: "4.0.0", integrity: "sha512-zod" },
      "node_modules/@scope/server": {
        version: "2.0.0",
        integrity: "sha512-server",
        dependencies: { helper: "1.0.0" },
        peerDependencies: { peer: "*" },
        optionalDependencies: { "native-other": "1.0.0" },
      },
      "node_modules/@scope/server/node_modules/helper": { version: "1.0.0" },
      "node_modules/helper": { version: "9.0.0" },
      "node_modules/peer": { version: "1.0.0", peer: true },
      "node_modules/native-other": { version: "1.0.0", optional: true, os: ["aix"] },
      "node_modules/interface-kit": { version: "3.0.0", dependencies: { "kit-icons": "1.0.0" } },
      "node_modules/kit-icons": { version: "1.0.0" },
      "node_modules/build-tool": { version: "5.0.0", dev: true },
    },
  });

  it("finds in the lockfile what the installed tree would keep, before anything is installed", async () => {
    const root = await staged();
    const imports = await backendImports(join(root, "dist"));
    expect([...imports].sort()).toEqual(["@scope/server", "zod"]);
    expect([...lockedRuntimePackages(locked(), imports)].sort()).toEqual([
      "node_modules/@scope/server",
      // The copy nested in the package that asks wins over the one at the top, as in Node.
      "node_modules/@scope/server/node_modules/helper",
      "node_modules/native-other",
      "node_modules/peer",
      "node_modules/zod",
    ]);
    // A development tool is never a runtime package, even when the backend names it.
    expect([...lockedRuntimePackages(locked(), ["build-tool", "absent"])]).toEqual([]);
  });

  it("writes an install of the runtime packages alone, each as the lockfile pins it", () => {
    const lock = locked();
    const manifest = {
      name: "app",
      version: "1.0.0",
      type: "module",
      scripts: { build: "tsc" },
      dependencies: { zod: "^4.0.0", "@scope/server": "2.0.0", "interface-kit": "3.0.0" },
      devDependencies: { "build-tool": "5.0.0" },
      overrides: { helper: "1.0.0" },
    };
    const kept = lockedRuntimePackages(lock, ["zod", "@scope/server"]);
    const slim = runtimeInstall(manifest, lock, kept);
    expect(slim.manifest).toEqual({
      name: "app",
      version: "1.0.0",
      type: "module",
      dependencies: { zod: "^4.0.0", "@scope/server": "2.0.0" },
      // The lockfile was resolved under the overrides, so npm must read it under them too.
      overrides: { helper: "1.0.0" },
    });
    expect(Object.keys(slim.lock.packages).sort()).toEqual(["", ...kept].sort());
    expect(slim.lock.packages[""]).toEqual({
      name: "app",
      version: "1.0.0",
      dependencies: { zod: "^4.0.0", "@scope/server": "2.0.0" },
    });
    for (const key of kept) expect(slim.lock.packages[key]).toBe(lock.packages[key]);
    expect(slim.lock.lockfileVersion).toBe(3);
  });

  it("reads the interface packages' notices from the checkout, held to the locked versions", async () => {
    const root = await staged();
    const modules = join(root, "node_modules");
    const lock = locked();
    const kept = lockedRuntimePackages(lock, ["zod", "@scope/server"]);
    for (const [path, content] of Object.entries({
      "interface-kit/package.json": '{"name":"interface-kit","version":"3.0.0"}',
      "interface-kit/LICENSE": "kit licence",
      "interface-kit/node_modules/inner/LICENSE": "another package's licence",
      "kit-icons/package.json": '{"name":"kit-icons","version":"1.0.0"}',
      "kit-icons/NOTICE.md": "icons notice",
      "kit-icons/lib/index.js": "",
      "helper/package.json": '{"name":"helper","version":"9.0.0"}',
      "build-tool/package.json": '{"name":"build-tool","version":"5.0.0"}',
      "build-tool/LICENSE": "never shipped",
    })) {
      await mkdir(dirname(join(modules, path)), { recursive: true });
      await writeFile(join(modules, path), content);
    }
    const output = join(root, "notices");
    // interface-kit, kit-icons and the unused top-level helper; never a development tool.
    expect(await checkoutNotices(modules, lock, kept, output)).toBe(3);
    expect(
      (await readdir(output, { recursive: true })).map((path) => path.split(sep).join("/")).sort(),
    ).toEqual(["interface-kit", "interface-kit/LICENSE", "kit-icons", "kit-icons/NOTICE.md"]);

    // A checkout that holds another version, or lacks a package, stops the build.
    await writeFile(
      join(modules, "kit-icons/package.json"),
      '{"name":"kit-icons","version":"1.0.1"}',
    );
    await expect(checkoutNotices(modules, lock, kept, output)).rejects.toThrow(
      "node_modules/kit-icons is 1.0.1 in this checkout, but the lockfile pins 1.0.0",
    );
    await rm(join(modules, "kit-icons"), { recursive: true });
    await expect(checkoutNotices(modules, lock, kept, output)).rejects.toThrow(
      "node_modules/kit-icons is not installed in this checkout",
    );
  });
});
it("verifies and extracts a self-contained payload into owned staging in a path with spaces", async () => {
  const f = await fixture();
  const result = await acquirePayload(f.expected, {
    parent: f.parent,
    host,
    transport: f.transport,
  });
  expect(await readFile(join(result.root, "package.json"), "utf8")).toContain("code60");
  expect(await readdir(result.owned)).toEqual(["application"]);
});

it("rejects unexpected engine bundle assets in a payload", async () => {
  const f = await fixture();
  await mkdir(join(f.root, "dist/engines/unsupported"), { recursive: true });
  await writeFile(join(f.root, "dist/engines/unsupported/engine.js"), "unsupported engine");
  await f.pack();
  await expect(
    acquirePayload(f.expected, { parent: f.parent, host, transport: f.transport }),
  ).rejects.toThrow("legacy external engine bundles");
});
it.each(["hash", "size", "missing asset", "inventory", "identity", "extra file"])(
  "rejects %s without leaving owned staging",
  async (mode) => {
    const f = await fixture();
    if (mode === "hash") f.expected.archive.sha256 = "0".repeat(64);
    if (mode === "size") f.expected.archive.size--;
    if (mode === "missing asset") {
      await rm(join(f.root, "dist/renderer/index.html"));
      await f.pack();
    }
    if (mode === "extra file") {
      await writeFile(join(f.root, "unexpected"), "x");
      await f.pack();
    }
    if (mode === "inventory" || mode === "identity") {
      const m = JSON.parse(await readFile(join(f.root, "payload.json"), "utf8"));
      if (mode === "inventory") m.files = [];
      else m.commit = "b".repeat(40);
      await writeFile(join(f.root, "payload.json"), JSON.stringify(m));
      await rm(f.archive);
      await writeArchive(f.root, f.archive);
      f.expected.archive.size = (await stat(f.archive)).size;
      f.expected.archive.sha256 = await sha256(f.archive);
    }
    await expect(
      acquirePayload(f.expected, { parent: f.parent, host, transport: f.transport }),
    ).rejects.toThrow();
    expect((await readdir(f.parent)).filter((p) => p.startsWith(".code60-payload"))).toEqual([]);
  },
);
it("rejects platform/unsafe parent before transport, and reports cleanup failures", async () => {
  const f = await fixture();
  const transport = vi.fn(f.transport);
  await expect(
    acquirePayload(f.expected, {
      parent: f.parent,
      host: { ...host, platform: "darwin", arch: "arm64" },
      transport,
    }),
  ).rejects.toThrow("platform mismatch");
  await symlink(f.parent, join(f.parent, "redirect"));
  await expect(
    acquirePayload(f.expected, { parent: join(f.parent, "redirect"), host, transport }),
  ).rejects.toThrow("Unsafe");
  expect(transport).not.toHaveBeenCalled();
  await expect(
    acquirePayload(f.expected, {
      parent: f.parent,
      host,
      transport: () => {
        throw new Error("offline");
      },
      remove: () => {
        throw new Error("busy");
      },
    }),
  ).rejects.toThrow("cleanup failed");
});
it("honors cancellation and bounded stalled downloads", async () => {
  const f = await fixture();
  const abort = new AbortController();
  abort.abort();
  await expect(
    acquirePayload(f.expected, {
      parent: f.parent,
      host,
      signal: abort.signal,
      transport: f.transport,
    }),
  ).rejects.toThrow();
  await expect(
    acquirePayload(f.expected, {
      parent: f.parent,
      host,
      timeout: 10,
      transport: () => new Readable({ read() {} }),
    }),
  ).rejects.toThrow();
  expect((await readdir(f.parent)).filter((p) => p.startsWith(".code60-payload"))).toEqual([]);
});
it("bounds release redirects, rejects external origins and HTTP errors", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://release-assets.githubusercontent.com/file" },
        }),
      )
      .mockResolvedValueOnce(new Response("fixture")),
  );
  expect(await new Response(await releaseTransport(value().archive.url)).text()).toBe("fixture");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: "https://attacker.example/file" } }),
      ),
  );
  await expect(releaseTransport(value().archive.url)).rejects.toThrow("Unapproved");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: value().archive.url } }),
      ),
  );
  await expect(releaseTransport(value().archive.url)).rejects.toThrow("Too many");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
  await expect(releaseTransport(value().archive.url)).rejects.toThrow("404");
});
it.each([
  ["traversal", [rawEntry("../escape")]],
  ["absolute", [rawEntry("/escape")]],
  ["duplicate", [rawEntry("file"), rawEntry("file")]],
  ["special", [rawEntry("device", { type: "3" })]],
  ["hard link", [rawEntry("link", { type: "1", link: "file" })]],
  ["escaping link", [rawEntry("link", { type: "2", link: "../outside" })]],
  [
    "link parent",
    [
      rawEntry("target", { type: "5" }),
      rawEntry("link", { type: "2", link: "target" }),
      rawEntry("link/file"),
    ],
  ],
  ["privileged mode", [rawEntry("file", { mode: 0o4755 })]],
  ["cycle", [rawEntry("a", { type: "2", link: "b" }), rawEntry("b", { type: "2", link: "a" })]],
  [
    "PAX traversal",
    [rawEntry("PaxHeader", { type: "x", content: "16 path=../evil\n" }), rawEntry("file")],
  ],
  ["bad PAX", [rawEntry("PaxHeader", { type: "x", content: "13 path=../x\n" }), rawEntry("file")]],
])("rejects unsafe tar %s before materializing entries", async (_name, parts) => {
  await expect(extractRaw(parts)).rejects.toThrow();
});
it("rejects truncated/corrupt and excessive archives", async () => {
  const root = await temp();
  await writeFile(join(root, "bad"), "corrupt");
  await expect(
    extractArchive(join(root, "bad"), join(root, "out"), join(root, "tar")),
  ).rejects.toThrow();
  await writeFile(join(root, "unfinished"), gzipSync(rawEntry("file")));
  await expect(
    extractArchive(
      join(root, "unfinished"),
      join(root, "unfinished-out"),
      join(root, "unfinished-tar"),
    ),
  ).rejects.toThrow("Incomplete");
  await expect(
    extractRaw([rawEntry("a"), rawEntry("b")], { bounds: { ...limits, entries: 1 } }),
  ).rejects.toThrow("excessive");
  await expect(
    extractRaw([rawEntry("a", { content: "x".repeat(1000) })], {
      bounds: { ...limits, expanded: 100 },
    }),
  ).rejects.toThrow("expanded");
  const h = rawEntry("a");
  h[0] = 255;
  await expect(extractRaw([h])).rejects.toThrow("checksum");
});
it("round-trips long UTF-8 paths and contained links", async () => {
  const root = await temp();
  const source = join(root, "source");
  await mkdir(source);
  const name = `${"long-path-".repeat(15)}é`;
  await writeFile(join(source, name), "content");
  await symlink(name, join(source, "link"));
  await writeArchive(source, join(root, "archive"));
  await extractArchive(join(root, "archive"), join(root, "out"), join(root, "tar"));
  expect(await readFile(join(root, "out/link"), "utf8")).toBe("content");
});
it("round-trips empty, small, and large archive entries at custom compression levels", async () => {
  const root = await temp();
  const source = join(root, "source");
  await mkdir(join(source, "nested"), { recursive: true });
  const large = Buffer.alloc(1_200_000, 0x5a);
  await writeFile(join(source, "empty.txt"), "");
  await writeFile(join(source, "nested/small.sh"), "#!/bin/sh\necho ok\n");
  await chmod(join(source, "nested/small.sh"), 0o755);
  await writeFile(join(source, "large.bin"), large);
  await symlink("nested/small.sh", join(source, "run.sh"));
  const archive = join(root, "fast.tar.gz");
  await writeArchive(source, archive, { level: 1 });
  const out = join(root, "out");
  await extractArchive(archive, out, join(root, "fast.tar"));
  expect((await stat(join(out, "empty.txt"))).size).toBe(0);
  // Windows files carry no executable bit.
  if (process.platform !== "win32")
    expect((await stat(join(out, "nested/small.sh"))).mode & 0o111).toBeTruthy();
  expect(await readFile(join(out, "large.bin"))).toEqual(large);
  expect(await readFile(join(out, "run.sh"), "utf8")).toBe("#!/bin/sh\necho ok\n");
});

it("rejects intermediate symlink traversal, cyclic symlink chains, and malformed PAX records in extractArchive", async () => {
  await expect(
    extractRaw([
      rawEntry("d1", { type: "5", mode: 0o755 }),
      rawEntry("d1/d2", { type: "5", mode: 0o755 }),
      rawEntry("d1/d2/d3", { type: "5", mode: 0o755 }),
      rawEntry("d1/d2/d3/d4", { type: "5", mode: 0o755 }),
      rawEntry("d1/d2/d3/d4/up", { type: "2", link: "../../.." }),
      rawEntry("d1/d2/d3/d4/esc", { type: "2", link: "up/../../escaped.txt" }),
    ]),
  ).rejects.toThrow("Unsafe archive link");

  await expect(
    extractRaw([rawEntry("a", { type: "2", link: "b" }), rawEntry("b", { type: "2", link: "a" })]),
  ).rejects.toThrow("Cyclic archive link");

  const badPax = "14 path_no_eq\n";
  await expect(
    extractRaw([
      rawEntry("PaxHeader", { type: "x", content: badPax }),
      rawEntry("entry.txt", { type: "0", content: "ok" }),
    ]),
  ).rejects.toThrow("Malformed PAX record");
});
