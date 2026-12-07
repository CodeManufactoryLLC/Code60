import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { treeFiles, verifyTree, writeTreeManifest } from "../scripts/desktop-tree.mjs";
import {
  assertSigned,
  parseReleaseDesktopArgs,
  releaseDesktop,
} from "../scripts/release-desktop.mjs";

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const descriptor = { commit: COMMIT, version: "1.2.3", os: "win32", arch: "x64", dirty: false };

async function tree() {
  const parent = await mkdtemp(join(tmpdir(), "code60-release-tree-"));
  directories.push(parent);
  const root = join(parent, "win-unpacked");
  for (const [path, body] of [
    ["Code60.exe", "MZ555"],
    ["resources/app.asar", "archive"],
    ["resources/backend/native/code60-host.exe", "MZ helper"],
    ["resources/node/bin/node.exe", "MZ node"],
  ]) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), body);
  }
  return { root, manifest: join(parent, "tree.json") };
}

describe("the package tree handed from the package job to the release job", () => {
  it("records every file by path, size and checksum, in a stable order", async () => {
    const { root, manifest } = await tree();
    const written = await writeTreeManifest(root, manifest, descriptor);
    expect(written).toMatchObject({
      commit: COMMIT,
      version: "1.2.3",
      target: "win32-x64",
      dirty: false,
    });
    expect(written.files.map((file) => file.path)).toEqual([
      "Code60.exe",
      "resources/app.asar",
      "resources/backend/native/code60-host.exe",
      "resources/node/bin/node.exe",
    ]);
    expect(written.files[0]).toMatchObject({
      size: 5,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.parse(await readFile(manifest, "utf8"))).toEqual(written);
    expect(await treeFiles(root)).toEqual(written.files);
    await expect(
      verifyTree(root, manifest, { commit: COMMIT, target: "win32-x64" }),
    ).resolves.toEqual(written);
  });

  it("refuses a tree with a changed, added or missing file", async () => {
    const { root, manifest } = await tree();
    await writeTreeManifest(root, manifest, descriptor);
    await writeFile(join(root, "resources", "app.asar"), "ARCHIVE");
    await expect(verifyTree(root, manifest)).rejects.toThrow("changed after it was tested");
    await writeFile(join(root, "resources", "app.asar"), "archive");
    await writeFile(join(root, "resources", "extra.dll"), "added");
    await expect(verifyTree(root, manifest)).rejects.toThrow("was not tested: resources/extra.dll");
    await rm(join(root, "resources", "extra.dll"));
    await rm(join(root, "Code60.exe"));
    await expect(verifyTree(root, manifest)).rejects.toThrow("missing a file: Code60.exe");
  });

  it("refuses a tree from another commit, another target, or uncommitted changes", async () => {
    const { root, manifest } = await tree();
    await writeTreeManifest(root, manifest, descriptor);
    await expect(verifyTree(root, manifest, { commit: "f".repeat(40) })).rejects.toThrow(
      "was built from",
    );
    await expect(verifyTree(root, manifest, { target: "win32-arm64" })).rejects.toThrow(
      "is for win32-x64",
    );
    await writeTreeManifest(root, manifest, { ...descriptor, dirty: true });
    await expect(verifyTree(root, manifest)).resolves.toMatchObject({ dirty: true });
    await expect(verifyTree(root, manifest, { commit: COMMIT })).rejects.toThrow(
      "uncommitted changes",
    );
    await writeFile(manifest, "{");
    await expect(verifyTree(root, manifest)).rejects.toThrow("not valid");
    await expect(
      writeTreeManifest(root, manifest, { ...descriptor, commit: "main" }),
    ).rejects.toThrow("committed build");
  });
});

describe("release signing of the Windows package", () => {
  it("needs a Windows target, a tree, its manifest and a full commit id", () => {
    const args = [
      "--target",
      "win32-x64",
      "--tree",
      "t",
      "--manifest",
      "m.json",
      "--commit",
      COMMIT,
    ];
    const cwd = tmpdir();
    expect(parseReleaseDesktopArgs(args, cwd)).toEqual({
      target: "win32-x64",
      tree: join(cwd, "t"),
      manifest: join(cwd, "m.json"),
      commit: COMMIT,
      output: join(cwd, "release", "signed", "win32-x64"),
    });
    expect(() => parseReleaseDesktopArgs(args.slice(0, 6), cwd)).toThrow("--commit is required");
    expect(() => parseReleaseDesktopArgs([...args.slice(0, 7), "main"], cwd)).toThrow(
      "full commit",
    );
    expect(() => parseReleaseDesktopArgs(["--target", "linux-x64", ...args.slice(2)], cwd)).toThrow(
      "No release signing",
    );
    expect(() => parseReleaseDesktopArgs([...args, "--publish", "yes"], cwd)).toThrow(
      "Unknown option",
    );
  });

  it("signs nothing without a signer and nothing from an unverified tree", async () => {
    const { root, manifest } = await tree();
    await writeTreeManifest(root, manifest, descriptor);
    const options = {
      target: "win32-x64",
      tree: root,
      manifest,
      commit: COMMIT,
      output: join(root, "..", "signed"),
    };
    await expect(releaseDesktop(options, { env: {} })).rejects.toThrow("needs a signer");
    const env = { CODE60_SIGN_MODE: "store", CODE60_SIGN_THUMBPRINT: "a".repeat(40) };
    await writeFile(join(root, "Code60.exe"), "other");
    await expect(releaseDesktop(options, { env })).rejects.toThrow("changed after it was tested");
  });

  it("accepts only a tree where every program is signed, and ours by one publisher", async () => {
    const { root } = await tree();
    const shell = join(root, "Code60.exe");
    const helper = join(root, "resources", "backend", "native", "code60-host.exe");
    const node = join(root, "resources", "node", "bin", "node.exe");
    const installer = join(root, "..", "Code60-1.2.3-win-x64.exe");
    const signatures = new Map([
      [shell, "Valid\r\nExample LLC\r\n"],
      [helper, "Valid\r\nExample LLC\r\n"],
      [node, "Valid\r\nOpenJS Foundation\r\n"],
      [installer, "Valid\r\nExample LLC\r\n"],
    ]);
    const options = {
      env: {},
      run: async (_file, _args, { env }) => ({ stdout: signatures.get(env.CODE60_SIGN_FILE) }),
    };
    const input = { tree: root, signed: [shell, helper], files: [installer] };
    expect(await assertSigned(input, options)).toBe("Example LLC");
    expect(await assertSigned({ ...input, expected: "Example LLC" }, options)).toBe("Example LLC");
    await expect(assertSigned({ ...input, expected: "Other LLC" }, options)).rejects.toThrow(
      "not Other LLC",
    );
    signatures.set(helper, "Valid\r\nSomeone Else\r\n");
    await expect(assertSigned(input, options)).rejects.toThrow("signed by Someone Else");
    signatures.set(helper, "NotSigned\r\n");
    await expect(assertSigned(input, options)).rejects.toThrow("Not signed");
    signatures.set(helper, "Valid\r\nExample LLC\r\n");
    signatures.set(installer, "HashMismatch\r\nExample LLC\r\n");
    await expect(assertSigned(input, options)).rejects.toThrow("HashMismatch");
  });
});
