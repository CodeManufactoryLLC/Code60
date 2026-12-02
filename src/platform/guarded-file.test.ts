import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bindGuardedTarget,
  captureGuardedRoot,
  createPrivateDirectory,
  discardGuardedStage,
  type GuardedFileIo,
  publishGuardedFile,
  readGuardedFile,
  stageGuardedFile,
} from "./index.js";

/**
 * A new private directory in the system's temporary folder, by its real path. On Windows a
 * mkdtemp directory inherits the temporary folder's access list, so nothing made inside it is
 * owner-only; the port's private directory is 0700 on POSIX, as mkdtemp makes it. Six random
 * characters, as mkdtemp adds, keep socket paths made inside as short.
 */
async function privateTemporaryDirectory(prefix: string, parent: string = tmpdir()) {
  const path = join(parent, `${prefix}${randomBytes(3).toString("hex")}`);
  await createPrivateDirectory(path);
  return realpath(path);
}

/** A link to a directory without privileges: a junction on Windows, a symbolic link elsewhere. */
const DIRECTORY_LINK = process.platform === "win32" ? "junction" : "dir";

/**
 * Gives `path` an exact Windows access list: the current user with full control and the Everyone
 * group with `everyone` (SDDL rights), set through PowerShell so the code under test never made
 * it. Editing the existing list is not enough on an elevated runner, which adds its own entries.
 */
function windowsAccessForEveryone(path: string, everyone: string): void {
  const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const line = execFileSync(join(system32, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
    windowsHide: true,
  });
  const user = /"(S-\d+(?:-\d+)+)"/.exec(line)?.[1];
  if (!user) throw new Error(`Cannot read the current account from: ${line}`);
  execFileSync(
    join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$acl = Get-Acl -LiteralPath $env:CODE60_ACL_PATH; $acl.SetSecurityDescriptorSddlForm($env:CODE60_ACL_SDDL); Set-Acl -LiteralPath $env:CODE60_ACL_PATH -AclObject $acl",
    ],
    {
      env: {
        ...process.env,
        CODE60_ACL_PATH: path,
        CODE60_ACL_SDDL: `O:${user}D:P(A;;FA;;;${user})(A;;${everyone};;;WD)`,
      },
      stdio: "ignore",
      windowsHide: true,
    },
  );
}

describe("guarded configuration files", () => {
  let root: string;
  beforeEach(async () => {
    // Private, so the files a test writes inside are owner-only on Windows too.
    root = await privateTemporaryDirectory("code60-guarded-");
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("pins native identities above Number's safe range without rounding", async () => {
    let inode = 9007199254740993n;
    const lstat = (async (
      path: Parameters<typeof fs.lstat>[0],
      options?: Parameters<typeof fs.lstat>[1],
    ) => {
      const info = await fs.lstat(path, options);
      if (typeof info.ino === "bigint") info.ino = inode;
      return info;
    }) as typeof fs.lstat;
    const io = { ...fs, lstat };
    const captured = await captureGuardedRoot(root, io);
    expect(captured.inode).toBe("9007199254740993");
    const target = await bindGuardedTarget(root, true, io);
    inode = 9007199254740992n;
    await expect(readGuardedFile(target, 1024, io)).rejects.toMatchObject({ code: "changed" });
  });
  it("cancels replacement or removal before publication while retaining the original and owned stage", async () => {
    const path = join(root, "mcp.json");
    await fs.writeFile(path, "original", { mode: 0o600 });
    const target = await bindGuardedTarget(root, true);
    const before = await readGuardedFile(target, 1024);
    const stage = await stageGuardedFile(target, Buffer.from("replacement"), 0o600);
    const controller = new AbortController();
    controller.abort();
    for (const selected of [stage, null]) {
      await expect(
        publishGuardedFile(target, before.revision, selected, 1024, fs, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(await fs.readFile(path, "utf8")).toBe("original");
      expect((await readGuardedFile(target, 1024)).revision).toBe(before.revision);
    }
    expect(await fs.readFile(join(root, stage.name), "utf8")).toBe("replacement");
    await discardGuardedStage(target, stage);
    expect(await fs.readdir(root)).toEqual(["mcp.json"]);
  });

  it("detects pathname replacement during a same-handle read", async () => {
    const path = join(root, "mcp.json");
    await fs.writeFile(path, "old", { mode: 0o600 });
    const target = await bindGuardedTarget(root, true);
    // On Windows, opening without following a link checks the path before and after the open;
    // the swap waits for the check that follows the read, the only one POSIX makes.
    let earlierChecks = process.platform === "win32" ? 2 : 0;
    const lstat = (async (
      file: Parameters<typeof fs.lstat>[0],
      options?: Parameters<typeof fs.lstat>[1],
    ) => {
      if (file === path && earlierChecks-- === 0) {
        await fs.writeFile(join(root, "replacement"), "old", { mode: 0o600 });
        // Windows refuses to rename over a file that is open, but lets the open file itself be
        // moved aside, so there the pathname is replaced in two steps.
        if (process.platform === "win32") await fs.rename(path, join(root, "moved-aside"));
        await fs.rename(join(root, "replacement"), path);
      }
      return fs.lstat(file, options);
    }) as typeof fs.lstat;
    await expect(readGuardedFile(target, 1024, { ...fs, lstat })).rejects.toMatchObject({
      code: "changed",
    });
  });

  it.each(["regular", "symlink", "hardlink"] as const)(
    "refuses a %s stage replacement between lstat and open without publishing it (SEC-4.3.15)",
    async (kind) => {
      const path = join(root, "mcp.json");
      await fs.writeFile(path, "original", { mode: 0o600 });
      const target = await bindGuardedTarget(root, true);
      const before = await readGuardedFile(target, 1024);
      const stage = await stageGuardedFile(target, Buffer.from("replacement"), 0o600);
      const temporary = join(root, stage.name);
      const decoy = join(root, "decoy");
      await fs.writeFile(decoy, "replacement", { mode: 0o600 });
      let swapped = false;
      const open = (async (...args: Parameters<typeof fs.open>) => {
        if (args[0] === temporary && !swapped) {
          swapped = true;
          await fs.rename(temporary, join(root, "owned-stage"));
          if (kind === "symlink") await fs.symlink(decoy, temporary);
          else if (kind === "hardlink") await fs.link(decoy, temporary);
          else await fs.writeFile(temporary, "replacement", { mode: 0o600 });
        }
        return fs.open(...args);
      }) as typeof fs.open;
      await expect(
        publishGuardedFile(target, before.revision, stage, 1024, { ...fs, open }),
      ).rejects.toThrow();
      expect(swapped).toBe(true);
      expect(await fs.readFile(path, "utf8")).toBe("original");
      expect((await readGuardedFile(target, 1024)).revision).toBe(before.revision);
      expect(await fs.readFile(decoy, "utf8")).toBe("replacement");
      expect(await fs.readFile(join(root, "owned-stage"), "utf8")).toBe("replacement");
    },
  );

  it("removes only its own stage after a failed sync and preserves the destination", async () => {
    const path = join(root, "mcp.json");
    await fs.writeFile(path, "old", { mode: 0o600 });
    const target = await bindGuardedTarget(root, true);
    const open = (async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args);
      if (String(args[0]).endsWith(".tmp"))
        handle.sync = async () => {
          throw new Error("synthetic full disk");
        };
      return handle;
    }) as typeof fs.open;
    await expect(
      stageGuardedFile(target, Buffer.from("new"), 0o600, { ...fs, open }),
    ).rejects.toThrow("synthetic full disk");
    expect(await fs.readdir(root)).toEqual(["mcp.json"]);
    expect(await fs.readFile(path, "utf8")).toBe("old");
  });

  it("never removes replaced stages or publishes tampered/oversized stage data", async () => {
    const target = await bindGuardedTarget(root, true);
    const before = await readGuardedFile(target, 1024);
    const stage = await stageGuardedFile(target, Buffer.from("new"), 0o600);
    await fs.rename(join(root, stage.name), join(root, "original-stage"));
    await fs.writeFile(join(root, stage.name), "foreign", { mode: 0o600 });
    await expect(discardGuardedStage(target, stage)).rejects.toMatchObject({ code: "changed" });
    await expect(publishGuardedFile(target, before.revision, stage, 1024)).rejects.toMatchObject({
      code: "changed",
    });
    expect(await fs.readFile(join(root, stage.name), "utf8")).toBe("foreign");
    const huge = await stageGuardedFile(target, Buffer.alloc(1025), 0o600);
    await expect(publishGuardedFile(target, before.revision, huge, 1024)).rejects.toMatchObject({
      code: "changed",
    });
    await discardGuardedStage(target, huge);
    expect((await readGuardedFile(target, 1024)).data).toBe(null);
  });

  it("refuses group-writable managed paths and never follows a symlink anchor", async () => {
    await fs.mkdir(join(root, "writable"), { mode: 0o777 });
    await fs.chmod(join(root, "writable"), 0o777);
    // Windows ignores the mode; the same directory as an access list.
    if (process.platform === "win32")
      if (process.platform === "win32")
        // Read, write and delete-child (FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_DELETE_CHILD):
        // the helper reads adding entries as a sticky directory allows, so a directory is writable by
        // others, as mode 0777 makes it, only when they may also remove what it holds.
        windowsAccessForEveryone(join(root, "writable"), "0x1201df");
    await expect(bindGuardedTarget(join(root, "writable"), false)).rejects.toMatchObject({
      code: "unsafe",
    });
    await fs.symlink(root, join(root, "link"), DIRECTORY_LINK);
    await expect(bindGuardedTarget(join(root, "link"), true)).rejects.toMatchObject({
      code: "unsafe",
    });
    const target = await bindGuardedTarget(root, true);
    await expect(
      readGuardedFile({ ...target, relative: "../mcp.json" }, 1024),
    ).rejects.toMatchObject({ code: "unsafe" });
  });

  it("checks revisions again after a delayed rename boundary", async () => {
    const path = join(root, "mcp.json");
    await fs.writeFile(path, "old", { mode: 0o600 });
    const target = await bindGuardedTarget(root, true);
    const before = await readGuardedFile(target, 1024);
    const stage = await stageGuardedFile(target, Buffer.from("new"), 0o600);
    const io: GuardedFileIo = {
      ...fs,
      checkpoint: async (step) => {
        if (step === "rename") await fs.writeFile(path, "external edit");
      },
    };
    await expect(
      publishGuardedFile(target, before.revision, stage, 1024, io),
    ).rejects.toMatchObject({ code: "changed" });
    expect(await fs.readFile(path, "utf8")).toBe("external edit");
    await discardGuardedStage(target, stage);
  });

  it("rechecks revision before deletion and rejects a recreated foreign file after unlink", async () => {
    const path = join(root, "mcp.json");
    await fs.writeFile(path, "original", { mode: 0o600 });
    const target = await bindGuardedTarget(root, true);
    const before = await readGuardedFile(target, 1024);

    // External edit right before unlink at the rename checkpoint must abort deletion.
    await expect(
      publishGuardedFile(target, before.revision, null, 1024, {
        ...fs,
        checkpoint: async (step) => {
          if (step === "rename") await fs.writeFile(path, "concurrent edit", { mode: 0o600 });
        },
      }),
    ).rejects.toMatchObject({ code: "changed" });
    expect(await fs.readFile(path, "utf8")).toBe("concurrent edit");

    // External recreation after unlink must fail post-publication verification.
    const latest = await readGuardedFile(target, 1024);
    await expect(
      publishGuardedFile(target, latest.revision, null, 1024, {
        ...fs,
        checkpoint: async (step) => {
          if (step === "directory-sync") await fs.writeFile(path, "foreign", { mode: 0o600 });
        },
      }),
    ).rejects.toMatchObject({ code: "changed" });
    expect(await fs.readFile(path, "utf8")).toBe("foreign");
  });

  it("rejects hard-linked stages before rename and preserves original errors if temp disappears during staging", async () => {
    const path = join(root, "mcp.json");
    await fs.writeFile(path, "original", { mode: 0o600 });
    const target = await bindGuardedTarget(root, true);
    const before = await readGuardedFile(target, 1024);
    const stage = await stageGuardedFile(target, Buffer.from("replacement"), 0o600);
    const temporary = join(root, stage.name);
    await expect(
      publishGuardedFile(target, before.revision, stage, 1024, {
        ...fs,
        lstat: (async (
          file: Parameters<typeof fs.lstat>[0],
          options?: Parameters<typeof fs.lstat>[1],
        ) => {
          const info = await fs.lstat(file, options);
          if (file === temporary && typeof info.nlink === "bigint") {
            return Object.assign(Object.create(Object.getPrototypeOf(info)), info, {
              nlink: 2n,
            });
          }
          return info;
        }) as typeof fs.lstat,
      }),
    ).rejects.toMatchObject({ code: "changed" });
    expect(await fs.readFile(path, "utf8")).toBe("original");
    await discardGuardedStage(target, stage);

    // If the temp file vanishes before stageGuardedFile's catch cleanup lstat, preserve the original error.
    const open = (async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args);
      if (String(args[0]).endsWith(".tmp")) {
        handle.sync = async () => {
          await fs.unlink(String(args[0]));
          throw new Error("original sync failure");
        };
      }
      return handle;
    }) as typeof fs.open;
    await expect(
      stageGuardedFile(target, Buffer.from("new"), 0o600, { ...fs, open }),
    ).rejects.toThrow("original sync failure");
  });
});
