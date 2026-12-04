import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  publicErrorMessage,
  unexpectedFailureMessage,
  unreadableRequestMessage,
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
