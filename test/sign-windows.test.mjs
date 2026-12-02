import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { builderConfiguration } from "../scripts/package-desktop.mjs";
import {
  signableFiles,
  signatureOf,
  signCommand,
  signerFromEnvironment,
  signFile,
  signTree,
} from "../scripts/sign-windows.mjs";

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
const THUMBPRINT = "0123456789abcdef0123456789abcdef01234567";
const file = join(tmpdir(), "Code60.exe");

describe("Windows signer selection", () => {
  it("signs nothing unless the environment names a signer", () => {
    expect(signerFromEnvironment({})).toEqual({ kind: "none" });
    expect(signerFromEnvironment({ CODE60_SIGN_MODE: "none" })).toEqual({ kind: "none" });
    expect(signCommand({ kind: "none" }, file)).toBeNull();
  });

  it("reads each signer's settings and refuses incomplete or malformed ones", () => {
    expect(
      signerFromEnvironment({ CODE60_SIGN_MODE: "store", CODE60_SIGN_THUMBPRINT: THUMBPRINT }),
    ).toEqual({ kind: "store", thumbprint: THUMBPRINT.toUpperCase(), timestampUrl: null });
    expect(
      signerFromEnvironment({
        CODE60_SIGN_MODE: "pfx",
        CODE60_SIGN_PFX: join(tmpdir(), "certificate.pfx"),
        CODE60_SIGN_PFX_PASSWORD: "example",
        CODE60_SIGN_TIMESTAMP_URL: "http://timestamp.example.com/rfc3161",
      }),
    ).toEqual({
      kind: "pfx",
      file: join(tmpdir(), "certificate.pfx"),
      timestampUrl: "http://timestamp.example.com/rfc3161",
    });
    expect(
      signerFromEnvironment({
        CODE60_SIGN_MODE: "trusted-signing",
        CODE60_SIGN_ENDPOINT: "https://eus.codesigning.azure.net/",
        CODE60_SIGN_ACCOUNT: "account",
        CODE60_SIGN_PROFILE: "profile",
      }),
    ).toMatchObject({ kind: "trusted-signing", account: "account", profile: "profile" });
    for (const env of [
      { CODE60_SIGN_MODE: "store" },
      { CODE60_SIGN_MODE: "store", CODE60_SIGN_THUMBPRINT: "abc" },
      { CODE60_SIGN_MODE: "pfx", CODE60_SIGN_PFX: join(tmpdir(), "c.pfx") },
      { CODE60_SIGN_MODE: "pfx", CODE60_SIGN_PFX: "c.pfx", CODE60_SIGN_PFX_PASSWORD: "x" },
      { CODE60_SIGN_MODE: "trusted-signing", CODE60_SIGN_ENDPOINT: "http://plain.example" },
      {
        CODE60_SIGN_MODE: "store",
        CODE60_SIGN_THUMBPRINT: THUMBPRINT,
        CODE60_SIGN_TIMESTAMP_URL: "x",
      },
      { CODE60_SIGN_MODE: "sigstore" },
    ])
      expect(() => signerFromEnvironment(env), JSON.stringify(env)).toThrow("CODE60_SIGN_");
  });
});

describe("Windows signing commands", () => {
  const store = { kind: "store", thumbprint: THUMBPRINT.toUpperCase(), timestampUrl: null };

  it("passes the file and every setting through the environment, never the command line", () => {
    const secret = "pfx-password-example";
    const env = {
      SystemRoot: "C:\\Windows",
      CODE60_SIGN_PFX_PASSWORD: secret,
      PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
    };
    for (const signer of [
      store,
      { kind: "pfx", file: join(tmpdir(), "c.pfx"), timestampUrl: "http://t.example.com" },
      { kind: "trusted-signing", endpoint: "https://e.example", account: "a", profile: "p" },
    ]) {
      const command = signCommand(signer, file, env);
      const line = command.args.join(" ");
      expect(command.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
      expect(line).not.toContain(file);
      expect(line).not.toContain(secret);
      expect(line).not.toContain(THUMBPRINT.toUpperCase());
      expect(command.env.CODE60_SIGN_FILE).toBe(file);
      // Another PowerShell edition's module path is not passed on.
      expect(command.env).not.toHaveProperty("PSModulePath");
      // Signing is followed by a check that Windows accepts the signature.
      expect(line).toContain("if ($s.Status -ne 'Valid') { throw");
    }
    expect(signCommand(store, file, env).env.CODE60_SIGN_THUMBPRINT).toBe(store.thumbprint);
    expect(signCommand(store, file, env).args.at(-1)).toContain("-HashAlgorithm SHA256");
    expect(() => signCommand(store, "Code60.exe", env)).toThrow("absolute path");
  });

  it("runs the command for a real signer and nothing for none", async () => {
    const run = vi.fn(async () => ({ stdout: "" }));
    expect(await signFile({ kind: "none" }, file, { run })).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(await signFile(store, file, { run, env: {} })).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    // A file held for a moment is tried again; a file that cannot be signed still fails.
    const held = vi.fn(async () => ({ stdout: "" })).mockRejectedValueOnce(new Error("in use"));
    expect(await signFile(store, file, { run: held, env: {} })).toBe(true);
    expect(held).toHaveBeenCalledTimes(2);
    const refused = vi.fn(async () => {
      throw new Error("refused");
    });
    await expect(signFile(store, file, { run: refused, env: {} })).rejects.toThrow("refused");
    expect(refused).toHaveBeenCalledTimes(3);
    expect(run.mock.calls[0][2].env.CODE60_SIGN_FILE).toBe(file);
  });

  it("reports a publisher only for a signature Windows accepts", async () => {
    const answer = (stdout) => ({ run: async () => ({ stdout }), env: {} });
    expect(await signatureOf(file, answer("Valid\r\nExample LLC\r\n"))).toEqual({
      status: "Valid",
      publisher: "Example LLC",
    });
    expect(await signatureOf(file, answer("UnknownError\r\nExample LLC\r\n"))).toEqual({
      status: "UnknownError",
      publisher: null,
    });
    expect(await signatureOf(file, answer("NotSigned\r\n"))).toEqual({
      status: "NotSigned",
      publisher: null,
    });
  });
});

describe("signing a package tree", () => {
  async function tree() {
    const root = await mkdtemp(join(tmpdir(), "code60-sign-tree-"));
    directories.push(root);
    for (const path of [
      "b/helper.exe",
      "a/addon.node",
      "node/bin/node.exe",
      "a/lib.DLL",
      "a/x.js",
      "a/darwin-arm64/addon.node",
    ]) {
      await mkdir(join(root, path, ".."), { recursive: true });
      // Only a file that starts as a Windows program does is one; the last is a macOS add-on.
      await writeFile(
        join(root, path),
        path.includes("darwin") ? "\xcf\xfa\xed\xfe" : "MZ fixture",
      );
    }
    return root;
  }
  const relative = (root, files) =>
    files.map((path) =>
      path
        .slice(root.length + 1)
        .split(sep)
        .join("/"),
    );

  it("finds program files only, in a stable order", async () => {
    const root = await tree();
    expect(relative(root, await signableFiles(root))).toEqual([
      "a/addon.node",
      "a/lib.DLL",
      "b/helper.exe",
      "node/bin/node.exe",
    ]);
  });

  it("signs what has no accepted signature and keeps what its own publisher signed", async () => {
    const root = await tree();
    const signedFiles = [];
    const run = vi.fn(async (_file, args, options) => {
      const target = options.env.CODE60_SIGN_FILE;
      if (args.at(-1).includes("Set-AuthenticodeSignature")) {
        signedFiles.push(target);
        return { stdout: "" };
      }
      return {
        stdout: target.endsWith("node.exe") ? "Valid\r\nOpenJS Foundation\r\n" : "NotSigned\r\n",
      };
    });
    const signer = { kind: "store", thumbprint: THUMBPRINT.toUpperCase(), timestampUrl: null };
    const result = await signTree(signer, root, { run, env: {} });
    expect(relative(root, result.signed)).toEqual(["a/addon.node", "a/lib.DLL", "b/helper.exe"]);
    expect(relative(root, result.kept)).toEqual(["node/bin/node.exe"]);
    expect(relative(root, signedFiles)).toEqual(relative(root, result.signed));
    expect(await signTree({ kind: "none" }, root, { run })).toEqual({ signed: [], kept: [] });
  });
});

describe("signing in the packaging configuration", () => {
  const base = {
    stage: "/stage",
    output: "/out",
    version: "1.2.3",
    os: "win32",
    formats: ["nsis"],
    electronVersion: "1.0.0",
  };

  it("leaves the packaging tool unsigned by default and hands it our signer when one is set", () => {
    expect(builderConfiguration(base).win).not.toHaveProperty("signtoolOptions");
    const signed = builderConfiguration({
      ...base,
      signer: { kind: "store", thumbprint: THUMBPRINT.toUpperCase(), timestampUrl: null },
    });
    expect(typeof signed.win.signtoolOptions.sign).toBe("function");
    expect(signed.win.signtoolOptions.signingHashAlgorithms).toEqual(["sha256"]);
    // No certificate, password or publisher is written into the configuration.
    expect(JSON.stringify(signed)).not.toMatch(/certificate|password|publisherName/i);
  });
});
