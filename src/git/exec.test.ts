import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeHost } from "../platform/index.js";
import { GitError, ownGitArgs, runGit, runSetupGit } from "./exec.js";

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
/** The owned runner's processes: each test queues the exit code and standard error of each. */
const owned = vi.hoisted(() => ({
  exits: [] as { code: number; stderr: string; hang?: boolean }[],
  spawned: 0,
}));
vi.mock("../platform/index.js", async (original) => ({
  ...(await original<typeof import("../platform/index.js")>()),
  spawnOwnedProcess: vi.fn(async () => {
    owned.spawned++;
    const exit = owned.exits.shift() ?? { code: 0, stderr: "" };
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    // A hanging process ends, with its streams, only when the runner stops it.
    let stopped = () => {};
    const exited = exit.hang
      ? new Promise<{ code: number | null; signal: string | null }>((resolve) => {
          stopped = () => resolve({ code: null, signal: "SIGKILL" });
        })
      : Promise.resolve({ code: exit.code, signal: null });
    const end = () => {
      stdout.end(exit.code === 0 && !exit.hang ? "done" : "");
      stderr.end(exit.stderr);
    };
    if (!exit.hang) end();
    return {
      stdin: new PassThrough(),
      stdout,
      stderr,
      exited,
      stop: async () => {
        if (exit.hang && !stdout.writableEnded) end();
        stopped();
      },
    };
  }),
}));
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  owned.exits = [];
  owned.spawned = 0;
});

/** What Git 2.50 prints when another process holds the lock file (the hint lines follow). */
const lockError = (path: string, prefix = "") =>
  `fatal: ${prefix}Unable to create '${path}': File exists.\n\nAnother git process seems to be running in this repository, e.g.\nan editor opened by 'git commit'.\n`;
const INDEX_LOCKED = lockError("/repo/.git/index.lock");
const REF_LOCKED = lockError(
  "/repo/.git/refs/heads/main.lock",
  "update_ref failed for ref 'refs/heads/main': cannot lock ref 'refs/heads/main': ",
);
const spawns = async () => vi.mocked((await import("node:child_process")).execFile).mock.calls;
/** Ends the running attempt the way a failed Git process does: 128 is Git's own fatal exit. */
const fail = (stderr: string, code = 128) =>
  child.complete?.(Object.assign(new Error(`exit ${code}`), { code }), "", stderr);

describe("Git lock retry (#1166)", () => {
  it("runs the command again after a lock error and returns its result", async () => {
    vi.useFakeTimers();
    for (const locked of [INDEX_LOCKED, REF_LOCKED]) {
      const before = (await spawns()).length;
      const pending = runGit(["add", "a"], "/repo");
      fail(locked);
      // Nothing is spawned until the first delay has passed.
      await vi.advanceTimersByTimeAsync(99);
      expect((await spawns()).length - before).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect((await spawns()).length - before).toBe(2);
      child.complete?.(null, "added", "");
      expect(await pending).toBe("added");
    }
  });

  it("gives up after the fourth attempt with the first attempt's error", async () => {
    vi.useFakeTimers();
    const pending = runGit(["update-ref", "refs/heads/main", "HEAD"], "/repo");
    const failure = pending.catch((error: unknown) => error);
    fail(REF_LOCKED);
    for (const delay of [100, 250, 500]) {
      await vi.advanceTimersByTimeAsync(delay);
      fail(INDEX_LOCKED);
    }
    const error = await failure;
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).stderr).toBe(REF_LOCKED);
    expect((error as GitError).message).toContain("git update-ref failed: fatal: update_ref");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await spawns()).toHaveLength(4);
  });

  it("fails at once on an error that is not a held lock file", async () => {
    vi.useFakeTimers();
    const notRetried = [
      "fatal: bad revision 'nope'\n",
      // The ref moved or cannot exist: waiting does not help, and the caller must see it.
      "fatal: update_ref failed for ref 'refs/heads/main': cannot lock ref 'refs/heads/main': is at 1111111 but expected 2222222\n",
      "fatal: cannot lock ref 'refs/heads/a/b': 'refs/heads/a' exists; cannot create 'refs/heads/a/b'\n",
      // The other repository's lock, reported by a push: the command ran on this side.
      `remote: error: cannot lock ref 'refs/heads/main': Unable to create '/o.git/refs/heads/main.lock': File exists.\n`,
      "error: could not lock config file .git/config: File exists\n",
    ];
    for (const stderr of notRetried) {
      const before = (await spawns()).length;
      const pending = runGit(["update-ref", "refs/heads/main", "HEAD"], "/repo");
      const rejected = expect(pending).rejects.toBeInstanceOf(GitError);
      fail(stderr);
      await rejected;
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await spawns()).length - before).toBe(1);
    }
  });

  it("does not repeat a command that can fail on a lock after part of its work", async () => {
    vi.useFakeTimers();
    const once: [string[], string][] = [
      // A merge that cannot move the branch leaves MERGE_HEAD behind.
      [["merge", "--no-edit", "side"], REF_LOCKED],
      [["push", "origin", "code60/x"], REF_LOCKED],
      // A commit takes the branch lock after its hooks ran and its commit object was written.
      [["commit", "-m", "x"], REF_LOCKED],
    ];
    for (const [args, stderr] of once) {
      const before = (await spawns()).length;
      const pending = runGit(args, "/repo");
      const rejected = expect(pending).rejects.toBeInstanceOf(GitError);
      fail(stderr);
      await rejected;
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await spawns()).length - before).toBe(1);
    }
    // A commit takes the index lock before anything else, so that failure is retried.
    const pending = runGit(["-c", "user.name=x", "commit", "-m", "x"], "/repo");
    fail(INDEX_LOCKED);
    await vi.advanceTimersByTimeAsync(100);
    child.complete?.(null, "committed", "");
    expect(await pending).toBe("committed");
  });

  it("stops waiting when the caller cancels, and spawns nothing more", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const pending = runGit(["add", "a"], "/repo", { signal: abort.signal });
    const rejected = expect(pending).rejects.toThrow("cancelled");
    fail(INDEX_LOCKED);
    await vi.advanceTimersByTimeAsync(50);
    abort.abort(new Error("cancelled"));
    await rejected;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await spawns()).toHaveLength(1);
  });

  it("keeps every attempt and delay inside the command's timeout", async () => {
    vi.useFakeTimers();
    const pending = runGit(["add", "a"], "/repo", { timeoutMs: 300 });
    const rejected = expect(pending).rejects.toThrow("index.lock");
    fail(INDEX_LOCKED);
    await vi.advanceTimersByTimeAsync(100);
    // The second attempt may use only what is left of the 300 ms.
    expect((await spawns())[1]?.[2]).toMatchObject({ timeout: 200 });
    fail(INDEX_LOCKED);
    // The next delay (250 ms) would pass the timeout, so the command fails now.
    await rejected;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await spawns()).toHaveLength(2);
  });

  it("retries the owned runner the same way", async () => {
    vi.useFakeTimers();
    owned.exits = [{ code: 128, stderr: INDEX_LOCKED }];
    const pending = runSetupGit(["--literal-pathspecs", "add", "a"], "/repo");
    // Waits on the spawns themselves: each poll moves the clock on, so the second process is
    // seen whenever the first one's streams have ended and the delay has passed.
    await vi.waitFor(() => expect(owned.spawned).toBe(1));
    await vi.waitFor(() => expect(owned.spawned).toBe(2));
    expect(await pending).toBe("done");

    owned.spawned = 0;
    owned.exits = [{ code: 128, stderr: "fatal: pathspec 'a' did not match any files\n" }];
    await expect(runSetupGit(["add", "a"], "/repo")).rejects.toThrow("did not match");
    expect(owned.spawned).toBe(1);
  });

  it("throws the first lock error when a later attempt fails another way", async () => {
    vi.useFakeTimers();
    const pending = runGit(["worktree", "add", "-b", "x", "/w/x", "HEAD"], "/repo");
    const failure = pending.catch((error: unknown) => error);
    fail(`Preparing worktree (new branch 'x')\n${REF_LOCKED}`, 255);
    await vi.advanceTimersByTimeAsync(100);
    // What a second run prints if the first one had got as far as creating the branch.
    fail("fatal: a branch named 'x' already exists\n", 255);
    const error = await failure;
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).stderr).toContain("cannot lock ref");
    expect((error as GitError).stderr).not.toContain("already exists");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await spawns()).toHaveLength(2);
  });

  it("reports a cancel or a timeout in a later attempt as itself", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const cancelled = runGit(["add", "a"], "/repo", { signal: abort.signal });
    const cancel = expect(cancelled).rejects.toThrow("cancelled");
    fail(INDEX_LOCKED);
    await vi.advanceTimersByTimeAsync(100);
    abort.abort(new Error("cancelled"));
    child.complete?.(new Error("killed"), "", "");
    await cancel;

    const slow = runGit(["add", "a"], "/repo");
    const timeout = expect(slow).rejects.toThrow("git add timed out");
    fail(INDEX_LOCKED);
    await vi.advanceTimersByTimeAsync(100);
    child.complete?.(Object.assign(new Error("spawn timeout"), { killed: true }), "", "");
    await timeout;

    // The owned runner's own timeout: the second attempt never exits.
    owned.exits = [
      { code: 128, stderr: INDEX_LOCKED },
      { code: 0, stderr: "", hang: true },
    ];
    const owner = runSetupGit(["add", "a"], "/repo");
    const stuck = expect(owner).rejects.toThrow("Git setup timed out");
    await vi.waitFor(() => expect(owned.spawned).toBe(2));
    await vi.advanceTimersByTimeAsync(60_000);
    await stuck;
  });

  it("counts only Git's own failure, not a lock line a hook or another failure prints", async () => {
    vi.useFakeTimers();
    const once: [string[], string, number][] = [
      // A pre-commit hook printed the line and failed: Git exits 1, and the hook has run.
      [["commit", "-m", "x"], INDEX_LOCKED, 1],
      // Output before the lock line: a hook ran before Git met the lock.
      [["commit", "-m", "x"], `hook note\n${INDEX_LOCKED}`, 128],
      // Git 2.50 warns about a held packed-refs.lock and goes on; the failure is the other line.
      [
        ["worktree", "add", "/w/x", "x"],
        `error: Unable to create '/repo/.git/packed-refs.lock': File exists.\nfatal: '/w/x' already exists\n`,
        128,
      ],
      [
        ["update-ref", "refs/heads/x", "HEAD"],
        `${REF_LOCKED}fatal: ref updates aborted by hook\n`,
        128,
      ],
    ];
    for (const [args, stderr, code] of once) {
      const before = (await spawns()).length;
      const pending = runGit(args, "/repo");
      const rejected = expect(pending).rejects.toBeInstanceOf(GitError);
      fail(stderr, code);
      await rejected;
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await spawns()).length - before).toBe(1);
    }

    // The same hook case through the owned runner, which is the one that runs commit hooks.
    owned.exits = [{ code: 1, stderr: INDEX_LOCKED }];
    await expect(runSetupGit(["commit", "-m", "x"], "/repo")).rejects.toThrow("index.lock");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(owned.spawned).toBe(1);
  });

  it("still retries the shapes Git itself prints for a held lock", async () => {
    vi.useFakeTimers();
    const retried: [string[], string, number][] = [
      // Progress text comes first, and `worktree add` exits 255.
      [
        ["worktree", "add", "-b", "x", "/w/x"],
        `Preparing worktree (new branch 'x')\n${REF_LOCKED}`,
        255,
      ],
      // A fetch reports each locked ref as an error and exits 1.
      [
        ["fetch", "origin", "main"],
        `error: cannot lock ref 'refs/remotes/origin/main': Unable to create '/repo/.git/refs/remotes/origin/main.lock': File exists.\n\nAnother git process seems to be running in this repository, e.g.\n`,
        1,
      ],
      [["commit", "-m", "x"], INDEX_LOCKED, 128],
    ];
    for (const [args, stderr, code] of retried) {
      const pending = runGit(args, "/repo");
      fail(stderr, code);
      await vi.advanceTimersByTimeAsync(100);
      child.complete?.(null, "ok", "");
      expect(await pending).toBe("ok");
    }
  });
});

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
