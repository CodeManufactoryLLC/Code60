import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  publicErrorMessage,
  unexpectedFailureMessage,
  unreadableRequestMessage,
  workflowActionError,
} from "./public-error.js";

describe("publicErrorMessage", () => {
  it("passes Code60's own messages through with credentials redacted", () => {
    expect(publicErrorMessage(new Error("Connect to a database first."))).toBe(
      "Connect to a database first.",
    );
    expect(publicErrorMessage(new Error("Bad token=ghp_abcdefghijklmnopqrstuvwxyz0123"))).toBe(
      "Bad token=[REDACTED].",
    );
    class StoreError extends Error {}
    expect(publicErrorMessage(new StoreError("Plan limit reached."))).toBe("Plan limit reached.");
  });

  it("replaces validation dumps and unreadable bodies", () => {
    const zod = (() => {
      try {
        z.object({ version: z.literal(1) }).parse({ version: 2 });
      } catch (error) {
        return error;
      }
    })();
    expect(publicErrorMessage(zod)).toBe(unreadableRequestMessage);
    expect(publicErrorMessage(new SyntaxError("Unexpected token } in JSON"))).toBe(
      unreadableRequestMessage,
    );
  });

  it("hides file system errors and defects", () => {
    const missing = Object.assign(
      new Error("ENOENT: no such file or directory, open '/Users/someone/.code60/x'"),
      { code: "ENOENT", errno: -2, syscall: "open" },
    );
    expect(publicErrorMessage(missing)).toBe(unexpectedFailureMessage);
    expect(publicErrorMessage(Object.assign(new Error("EACCES: denied"), { code: "EACCES" }))).toBe(
      unexpectedFailureMessage,
    );
    expect(publicErrorMessage(new TypeError("Cannot read properties of undefined"))).toBe(
      unexpectedFailureMessage,
    );
    expect(publicErrorMessage("text")).toBe(unexpectedFailureMessage);
    expect(publicErrorMessage(new Error(""))).toBe(unexpectedFailureMessage);
  });
});

describe("workflowActionError", () => {
  const system = (code: string, path = "/Users/someone/.code60/worktrees/run") =>
    Object.assign(new Error(`${code}: failed, realpath '${path}'`), {
      code,
      errno: -2,
      syscall: "realpath",
    });

  it("says in plain words which kind of folder problem stopped a workflow action", () => {
    const shown = (code: string) => publicErrorMessage(workflowActionError(system(code)));
    expect(shown("ENOENT")).toBe("A folder or file this workflow uses is missing.");
    expect(shown("ENOTDIR")).toBe("A path this workflow uses is no longer a folder.");
    expect(shown("EACCES")).toBe(
      "Code60 does not have permission to use a folder this workflow needs.",
    );
    expect(shown("EPERM")).toBe(
      "Code60 does not have permission to use a folder this workflow needs.",
    );
    for (const code of ["ENOENT", "ENOTDIR", "EACCES", "EPERM"])
      expect(shown(code)).not.toContain("/Users/someone");
  });

  it("leaves other failures to the usual public message", () => {
    const busy = system("EBUSY");
    expect(workflowActionError(busy)).toBe(busy);
    expect(publicErrorMessage(workflowActionError(busy))).toBe(unexpectedFailureMessage);
    const own = new Error("Unknown workflow.");
    expect(workflowActionError(own)).toBe(own);
    expect(workflowActionError("text")).toBe("text");
    // A Code60 error that only mentions a code is not a file system error.
    const named = Object.assign(new Error("Stop acknowledgement is pending"), { code: "ENOENT" });
    expect(workflowActionError(named)).toBe(named);
  });
});
