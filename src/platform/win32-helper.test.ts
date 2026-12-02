import { describe, expect, it } from "vitest";
import { win32Host } from "./host-win32.js";
import { runWindowsHelper } from "./win32-helper.js";

/** Node stands in for the helper: it prints and exits the way the helper does. */
const fakeHelper = (script: string) => runWindowsHelper(["-e", script], process.execPath);
const failWith = (message: string) =>
  `process.stderr.write(${JSON.stringify(`Code60 Windows helper: ${message}\n`)}); process.exit(1)`;

describe("the Windows host helper runner", () => {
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

  it("fails closed when asking about ownership goes wrong", () => {
    // Without an injected system the adapter runs the built helper. Where it is missing, or the
    // object does not exist, the question is refused rather than answered.
    const host = win32Host("x64", { SystemRoot: "C:\\Windows" });
    expect(() =>
      host.ownerOnly("C:\\code60-missing-directory\\file", { mode: 0o100600 }),
    ).toThrow();
  });
});
