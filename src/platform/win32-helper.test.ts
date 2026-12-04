import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { win32Host } from "./host-win32.js";
import { runWindowsHelper, runWindowsHelperAsync, windowsHelperPath } from "./win32-helper.js";

/** Node stands in for the helper: it prints and exits the way the helper does. */
const fakeHelper = (script: string) => runWindowsHelper(["-e", script], process.execPath);
const failWith = (message: string) =>
  `process.stderr.write(${JSON.stringify(`Code60 Windows helper: ${message}\n`)}); process.exit(1)`;

describe("the Windows host helper runner", () => {
  it("finds the helper in a packaged app's backend tree when none was built beside the module", async () => {
    const resources = await mkdtemp(join(tmpdir(), "code60-resources-"));
    try {
      const packaged = join(resources, "backend", "dist", "platform", "code60-host.exe");
      await mkdir(join(packaged, ".."), { recursive: true });
      await writeFile(packaged, "");
      // A checkout that has built the helper finds its own first.
      const built = join(import.meta.dirname, "..", "..", "dist", "platform", "code60-host.exe");
      expect(windowsHelperPath(resources)).toBe(existsSync(built) ? built : packaged);
    } finally {
      await rm(resources, { recursive: true, force: true });
    }
  });

  it("returns what the helper printed", () => {
    expect(fakeHelper(`process.stdout.write('{"owner":"current","ownerOnly":true}\\n')`)).toBe(
      '{"owner":"current","ownerOnly":true}\n',
    );
  });

  it("reports Windows errors as the Node error codes callers expect", () => {
    for (const [number, code] of [
      ["2", "ENOENT"],
      ["3", "ENOENT"],
      ["5", "EACCES"],
      ["32", "EBUSY"],
      ["33", "EBUSY"],
      ["80", "EEXIST"],
      ["183", "EEXIST"],
    ] as const)
      expect(() => fakeHelper(failWith(`Cannot open object (Windows error ${number})`))).toThrow(
        expect.objectContaining({
          code,
          message: `Code60 Windows helper: Cannot open object (Windows error ${number})`,
        }),
      );
    // An error with no mapping keeps its message and gains no code.
    let unmapped: unknown;
    try {
      fakeHelper(failWith("Invalid operation"));
    } catch (error) {
      unmapped = error;
    }
    expect(unmapped).toBeInstanceOf(Error);
    expect((unmapped as NodeJS.ErrnoException).code).toBeUndefined();
    expect((unmapped as Error).message).toBe("Code60 Windows helper: Invalid operation");
  });

  it("runs the helper without blocking, with the same answers and errors", async () => {
    await expect(
      runWindowsHelperAsync(["-e", "process.stdout.write('made')"], process.execPath),
    ).resolves.toBe("made");
    await expect(
      runWindowsHelperAsync(
        ["-e", failWith("Cannot create private directory (Windows error 183)")],
        process.execPath,
      ),
    ).rejects.toMatchObject({ code: "EEXIST" });
  });

  it("fails closed when making a private directory goes wrong", async () => {
    // The parent is a regular file, so no directory can be made below it on any system. Where
    // the built helper is missing the call fails before it runs; where it exists, Windows refuses.
    const root = await mkdtemp(join(tmpdir(), "code60-helper-"));
    try {
      const file = join(root, "file");
      await writeFile(file, "");
      const host = win32Host("x64", { SystemRoot: "C:\\Windows" });
      await expect(host.makePrivateDirectory(join(file, "below"))).rejects.toThrow();
      await expect(
        host.makePrivateDirectory(join(file, "below"), { exclusive: true }),
      ).rejects.toThrow();
      expect(() => host.makePrivateDirectorySync(join(file, "below"))).toThrow();
      // A directory that exists is left as it is without asking the helper at all.
      await expect(host.makePrivateDirectory(root)).resolves.toBeUndefined();
      expect(() => host.makePrivateDirectorySync(root)).not.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails closed when asking about ownership goes wrong", () => {
    // Without an injected system the adapter runs the built helper. Where it is missing, or the
    // object does not exist, the question is refused rather than answered.
    const host = win32Host("x64", { SystemRoot: "C:\\Windows" });
    expect(() =>
      host.ownerOnly("C:\\code60-missing-directory\\file", { mode: 0o100600 }),
    ).toThrow();
  });

  it("stamps a process through the built helper, or fails where there is none", async () => {
    const host = win32Host("x64", { SystemRoot: "C:\\Windows" });
    await host.processCreated(process.pid).then(
      (created) => expect(created).toMatch(/^[1-9]\d*$/),
      (error) => expect(error).toBeInstanceOf(Error),
    );
  });
});
