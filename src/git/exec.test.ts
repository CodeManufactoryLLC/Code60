import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeHost } from "../platform/index.js";
import { ownGitArgs, runGit } from "./exec.js";

const child = vi.hoisted(() => ({
  kill: vi.fn(),
  complete: undefined as
    | undefined
    | ((error: Error | null, stdout: string, stderr: string) => void),
}));
vi.mock("node:child_process", () => ({
  execFile: vi.fn((_command, _args, _options, callback) => {
    child.complete = callback;
    return { kill: child.kill };
  }),
}));
afterEach(() => vi.clearAllMocks());

describe("Git subprocess cancellation", () => {
  it("waits for process completion before rejecting cancellation", async () => {
    const abort = new AbortController();
    const pending = runGit(["diff"], "/repo", { signal: abort.signal });
    const rejected = expect(pending).rejects.toThrow("cancelled");
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    abort.abort(new Error("cancelled"));
    // The host port stops a child at once: SIGKILL on POSIX, and on Windows, which has no
    // signals, a plain kill, which ends the process the same way.
    expect(child.kill).toHaveBeenCalledWith(...(process.platform === "win32" ? [] : ["SIGKILL"]));
    await Promise.resolve();
    expect(settled).toBe(false);
    child.complete?.(new Error("killed"), "partial diff", "");
    await rejected;
    expect(settled).toBe(true);
  });
  it("removes the abort listener after normal completion", async () => {
    const abort = new AbortController();
    const pending = runGit(["diff"], "/repo", { signal: abort.signal });
    child.complete?.(null, "patch", "");
    expect(await pending).toBe("patch");
    abort.abort();
    expect(child.kill).not.toHaveBeenCalled();
  });
  it("does not spawn a pre-cancelled request", async () => {
    const abort = new AbortController();
    abort.abort(new Error("already cancelled"));
    const { execFile } = await import("node:child_process");
    await expect(runGit(["diff"], "/repo", { signal: abort.signal })).rejects.toThrow(
      "already cancelled",
    );
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe("Git arguments", () => {
  it("enables long paths for Code60's own Git commands on Windows only", () => {
    expect(ownGitArgs(["status"], createFakeHost({ os: "win32" }))).toEqual([
      "-c",
      "core.longpaths=true",
      "status",
    ]);
    expect(ownGitArgs(["status"], createFakeHost({ os: "linux" }))).toEqual(["status"]);
    expect(ownGitArgs(["status"], createFakeHost({ os: "darwin" }))).toEqual(["status"]);
  });
  it("passes the host's arguments to git and names the subcommand in errors", async () => {
    const { execFile } = await import("node:child_process");
    const pending = runGit(["diff"], "/repo");
    expect(vi.mocked(execFile).mock.calls[0]?.[1]).toEqual(ownGitArgs(["diff"]));
    child.complete?.(new Error("exit 1"), "", "fatal: bad\n");
    await expect(pending).rejects.toThrow("git diff failed: fatal: bad");
  });
});
