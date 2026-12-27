import { execFile } from "node:child_process";
import {
  devTelemetry,
  type HostPlatform,
  hostPlatform,
  spawnOwnedProcess,
} from "../platform/index.js";

const DEFAULT_GIT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 256 * 1024 * 1024;

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly stderr: string,
    readonly exitCode: number | null,
    /** True when the command was stopped because it ran past its timeout. */
    readonly timedOut = false,
  ) {
    super(message);
    this.name = "GitError";
  }
}

/**
 * The full argument list for one of Code60's own `git` invocations. On Windows it enables
 * `core.longpaths` for that command, so checkouts deeper than MAX_PATH (260 characters) work
 * without changing the user's global configuration.
 */
export function ownGitArgs(args: readonly string[], host: HostPlatform = hostPlatform()): string[] {
  return host.os === "win32" ? ["-c", "core.longpaths=true", ...args] : [...args];
}

/** The Git command an argument list runs, past any leading `-c name=value` options. */
function subcommand(args: readonly string[]): string {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "-c" || arg === "-C") i++;
    else if (!arg.startsWith("-")) return arg;
  }
  return "";
}

export interface GitExecOptions {
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
  env?: Readonly<Record<string, string>>;
}

/**
 * Waits before each further attempt of a command that failed on a held lock file. Four attempts
 * at most: the first, then one after 100 ms, 250 ms and 500 ms, so a command waits 850 ms in all
 * at worst, on top of the time its own attempts take.
 */
const LOCK_RETRY_DELAYS_MS = [100, 250, 500] as const;

/**
 * The line Git prints when it cannot take a lock file of this repository because another process
 * (an editor, the person's shell) holds it. Checked against Git 2.50.1:
 *
 * - `fatal: Unable to create '<path>/index.lock': File exists.`
 * - `fatal: cannot lock ref '<ref>': Unable to create '<path>.lock': File exists.`
 * - `fatal: update_ref failed for ref '<ref>': cannot lock ref '<ref>': Unable to create
 *   '<path>.lock': File exists.`
 * - `error: cannot lock ref '<ref>': Unable to create '<path>.lock': File exists.` (a fetch)
 *
 * Not matched, because waiting does not help or the command ran: `cannot lock ref` with another
 * cause (`is at <oid> but expected <oid>`, `'<ref>' exists; cannot create`), a line a push relays
 * from the other repository (`remote: error: cannot lock ref`), and
 * `could not lock config file`.
 */
const HELD_LOCK = /^(?:fatal|error): (?:.*: )?Unable to create '(.+\.lock)': File exists\.?\s*$/;
/** A line in which Git reports a failure. A held lock's hint lines and progress text are not. */
const FAILURE_LINE = /^(?:fatal|error): /;
/** The exit code of a Git command that stopped at its own `fatal:` line. */
const GIT_FATAL_EXIT = 128;

/**
 * Commands that can meet a held lock after part of their work, so they are never run again here:
 * a merge that cannot move the branch leaves `MERGE_HEAD` behind and a second run fails another
 * way, and a push did its work in the other repository.
 */
const NEVER_RETRIED = new Set([
  "merge",
  "push",
  "pull",
  "rebase",
  "cherry-pick",
  "revert",
  "am",
  "stash",
]);

/**
 * True when the command failed only because a lock file is held, and running it again is safe.
 * Git takes its lock before it changes what the lock protects, so the failed command changed
 * nothing.
 *
 * Only Git's own failure counts. Every failure line of the output must be a held-lock line: with
 * any other `fatal:` or `error:` line the command failed for another reason (Git 2.50 only warns
 * about a held `packed-refs.lock` and goes on), and is not run again.
 *
 * A commit runs hooks, whose output shares standard error, and it takes its branch lock after
 * its hooks ran and its commit object was written. So a commit is retried only for the index
 * lock it takes before anything else: the lock line is the first line of the output and Git
 * exited with its own fatal code. A failed hook that printed such a line makes Git exit 1.
 */
function failedOnHeldLock(args: readonly string[], error: GitError): boolean {
  const lines = error.stderr.split(/\r?\n/);
  const failures = lines.filter((line) => FAILURE_LINE.test(line));
  const locks = failures.map((line) => HELD_LOCK.exec(line)?.[1]);
  if (locks.length === 0 || locks.includes(undefined)) return false;
  const command = subcommand(args);
  if (NEVER_RETRIED.has(command)) return false;
  if (command !== "commit") return true;
  return (
    error.exitCode === GIT_FATAL_EXIT &&
    HELD_LOCK.test(lines[0] ?? "") &&
    locks.every((lock) => /[\\/]index\.lock$/.test(lock ?? ""))
  );
}

/** Resolves after `ms`, or rejects with the signal's reason as soon as the caller cancels. */
function lockRetryDelay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Runs one Git command, and runs it again after a short wait while it fails on a lock file that
 * another process holds (#1166). Every other failure is thrown at once. The lock file itself is
 * never touched. All attempts and waits share the one `timeoutMs`: `attempt` gets what is left of
 * it, and no wait starts that would pass it.
 *
 * Once an attempt failed on a held lock, that first error is the one thrown, when the attempts
 * are spent and also when a later attempt fails in another way: the caller sees why the command
 * could not run, not what a second run made of it. A cancel or a timeout in a later attempt is
 * still thrown as itself.
 */
async function retryOnHeldLock<T>(
  args: readonly string[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
  attempt: (timeoutMs: number) => Promise<T>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let first: GitError | undefined;
  for (let tries = 0; ; tries++) {
    try {
      return await attempt(Math.max(1, deadline - Date.now()));
    } catch (error) {
      // A cancel, or the owned runner's timeout, is no GitError.
      if (!(error instanceof GitError) || error.timedOut) throw error;
      if (!failedOnHeldLock(args, error)) throw first ?? error;
      first ??= error;
      const delay = LOCK_RETRY_DELAYS_MS[tries];
      if (delay === undefined || Date.now() + delay >= deadline) throw first;
      signal?.throwIfAborted();
      await lockRetryDelay(delay, signal);
    }
  }
}

/** Runs `git` with an argument array (never a shell) and returns standard output. */
export function runGit(
  args: readonly string[],
  cwd: string,
  options: GitExecOptions = {},
): Promise<string> {
  return execGit(args, cwd, options, "utf8");
}

/**
 * Like {@link runGit}, but returns standard output as raw bytes, for content that must not be
 * decoded lossily (invalid UTF-8 would otherwise become U+FFFD and be indistinguishable).
 */
export function runGitBytes(
  args: readonly string[],
  cwd: string,
  options: GitExecOptions = {},
): Promise<Buffer> {
  return execGit(args, cwd, options, "buffer");
}

function execGit(
  args: readonly string[],
  cwd: string,
  options: GitExecOptions,
  encoding: "utf8",
): Promise<string>;
function execGit(
  args: readonly string[],
  cwd: string,
  options: GitExecOptions,
  encoding: "buffer",
): Promise<Buffer>;
function execGit(
  args: readonly string[],
  cwd: string,
  options: GitExecOptions,
  encoding: "utf8" | "buffer",
): Promise<string | Buffer> {
  return retryOnHeldLock(
    args,
    options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    options.signal,
    (timeoutMs) => execGitOnce(args, cwd, { ...options, timeoutMs }, encoding),
  );
}

/** One `git` process. */
function execGitOnce(
  args: readonly string[],
  cwd: string,
  options: GitExecOptions,
  encoding: "utf8" | "buffer",
): Promise<string | Buffer> {
  const env = { ...process.env, ...options.env };
  const signal = options.signal;
  // Contributor dev telemetry: one span per git invocation.
  const span = devTelemetry().span("git.command", { args, cwd });
  return new Promise<string | Buffer>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => hostPlatform().forceStop(child);
    // Do not pass execFile a signal: its abort callback can precede process exit.
    // Settle only from the normal completion callback, after Git releases its index.
    const child = execFile(
      "git",
      ownGitArgs(args),
      {
        cwd,
        env,
        timeout: options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        encoding,
        windowsHide: true,
      },
      (error, stdout: string | Buffer, stderrOutput: string | Buffer) => {
        const stderr = stderrOutput.toString();
        signal?.removeEventListener("abort", abort);
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        if (error === null) {
          resolve(stdout);
          return;
        }
        const code = typeof error.code === "number" ? error.code : null;
        const detail = stderr.trim() || error.message;
        const what = error.killed ? "timed out" : "failed";
        reject(
          new GitError(
            `git ${subcommand(args)} ${what}: ${detail}`,
            args,
            stderr,
            code,
            error.killed === true,
          ),
        );
      },
    );
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  }).then(
    (stdout) => {
      span.end({ exitCode: 0, stdoutBytes: stdout.length });
      return stdout;
    },
    (error: unknown) => {
      if (error instanceof GitError)
        span.fail(error, { exitCode: error.exitCode, stderr: error.stderr });
      else span.end({ aborted: true }, "cancelled");
      throw error;
    },
  );
}

/** Setup mutations can invoke hooks/signers: cancel their entire owned process tree. */
export function runSetupGit(
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<string> {
  return retryOnHeldLock(args, DEFAULT_GIT_TIMEOUT_MS, signal, (timeoutMs) =>
    runSetupGitOnce(args, cwd, signal, timeoutMs),
  );
}

/** One owned `git` process tree. */
async function runSetupGitOnce(
  args: readonly string[],
  cwd: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<string> {
  signal?.throwIfAborted();
  const child = await spawnOwnedProcess(["git", ...ownGitArgs(args)], cwd);
  let failure: unknown;
  let stdout = "";
  let stderr = "";
  let bytes = 0;
  let stopping: Promise<void> | undefined;
  const stop = (reason: unknown) => {
    failure ??= reason;
    stopping ??= child.stop(0);
    void stopping.catch(() => {});
  };
  const abort = () => stop(signal?.reason ?? new Error("Git setup cancelled"));
  const timer = setTimeout(() => stop(new Error("Git setup timed out")), timeoutMs);
  const streams = [child.stdout, child.stderr].map(
    (stream, index) =>
      new Promise<void>((resolve) => {
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > MAX_BUFFER) {
            stop(new Error("Git setup output limit exceeded"));
            return;
          }
          if (index === 0) stdout += chunk;
          else stderr += chunk;
        });
        stream.once("end", resolve);
        stream.once("close", resolve);
        stream.once("error", (cause) => {
          stop(cause);
          resolve();
        });
      }),
  );
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  child.stdin.end();
  try {
    const [exit] = await Promise.all([child.exited, ...streams]);
    await stopping;
    if (failure) throw failure;
    if (exit.code !== 0)
      throw new GitError(
        `git ${args[0] ?? ""} failed: ${stderr.trim() || exit.signal || exit.code}`,
        args,
        stderr,
        exit.code,
      );
    return stdout;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    await child.stop(0);
  }
}
