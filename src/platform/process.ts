import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { resolveCommand } from "./command.js";
import { devTelemetry } from "./dev-telemetry.js";
import { windowsHelperPath } from "./win32-helper.js";

interface ProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface OwnedProcess {
  pid: number;
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  exited: Promise<ProcessExit>;
  hasExited(): boolean;
  stop(graceMs?: number): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const EXIT_DEADLINE_MS = 7_000;

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function boundedExit(exited: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Owned process cleanup exceeded seven seconds")),
          EXIT_DEADLINE_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Keeps a failed start from crashing this process. When a program cannot start (on Windows, for
 * one, when its working directory is longer than MAX_PATH) Node still creates its pipes, and
 * reading the unconnected ones fails; the start error is reported through the child instead.
 */
function quietPipes(child: { stdio: readonly unknown[] }) {
  for (const pipe of child.stdio) (pipe as NodeJS.EventEmitter | null)?.on?.("error", () => {});
}

function streams(child: ChildProcessWithoutNullStreams) {
  child.stdin.on("error", () => {}); // ACP reports transport failure separately.
  child.on("error", () => {});
  return { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr };
}

export interface OwnedProcessOptions {
  /**
   * Ends the program and everything in its process group when this process dies without
   * stopping it, as when it crashes or is killed. Windows always does this: the helper's Job
   * Object ends the tree once this process is gone. POSIX runs a small watcher for it.
   */
  endWithOwner?: boolean;
  /** Suppress process telemetry for helpers with private arguments. */
  privateArguments?: boolean;
}

/**
 * The watcher's script. Its input is a pipe from this process, and nothing else holds the
 * pipe's other end. A release line means the group is gone and the watcher is no longer needed.
 * End of input without one means this process died, because the operating system closed its
 * end: the watcher then stops the group politely, and forces what is left after five seconds.
 */
const OWNER_WATCH = [
  "IFS= read -r line && exit 0",
  'kill -s TERM -- "-$1" 2>/dev/null || exit 0',
  "n=0",
  'while [ "$n" -lt 5 ] && kill -s 0 -- "-$1" 2>/dev/null; do sleep 1; n=$((n + 1)); done',
  'kill -s KILL -- "-$1" 2>/dev/null',
  "exit 0",
].join("\n");

/** How often a released program's group is checked for being gone. */
const GROUP_GONE_POLL_MS = 1_000;

export interface OwnerWatch {
  /** The watcher's process ID, or undefined when it could not start. */
  readonly pid: number | undefined;
  /** Lets the watcher exit without signalling anything; call once the group is gone. */
  release(): void;
}

/**
 * Starts a watcher, in a session of its own so a terminal's signals never reach it, that ends
 * `group` if this process dies before releasing it. Release it only once the group is gone: a
 * process ID is never reused while its group exists, so the watcher can never signal a later
 * group that happens to reuse the identifier.
 */
export function watchOwner(group: number): OwnerWatch {
  let watcher: ChildProcess | undefined;
  try {
    watcher = spawn("/bin/sh", ["-c", OWNER_WATCH, "code60-owner-watch", String(group)], {
      // Nothing of this process's environment, and no hold on any working directory.
      cwd: "/",
      env: { PATH: "/usr/bin:/bin" },
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
  } catch {
    // Without a watcher the next start still stops the agent, once its run is proven to own it.
    return { pid: undefined, release() {} };
  }
  watcher.on("error", () => {});
  watcher.stdin?.on("error", () => {});
  // The watcher never keeps this process running.
  watcher.unref();
  const input = watcher.stdin;
  return {
    pid: watcher.pid,
    release() {
      if (input === null || input.destroyed || input.writableEnded) return;
      input.end("release\n");
    },
  };
}

async function posixProcess(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  options: OwnedProcessOptions,
): Promise<OwnedProcess> {
  const child = spawn(file, args, {
    cwd,
    env,
    detached: true,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  quietPipes(child);
  let info: ProcessExit | undefined;
  const exited = new Promise<ProcessExit>((resolve) => {
    child.once("exit", (code, signal) => {
      info = { code, signal };
      resolve(info);
    });
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) =>
      reject(new Error(`could not start '${file}': ${error.message}`, { cause: error })),
    );
  });
  const pid = child.pid as number;
  let deadline = Number.POSITIVE_INFINITY;
  let stopping: Promise<void> | undefined;
  let terminationSent = false;
  const watch = options.endWithOwner ? watchOwner(pid) : undefined;
  if (watch !== undefined) {
    // Descendants can outlive the program; the watcher stays until the whole group is gone.
    void exited.then(() => {
      const timer = setInterval(() => {
        if (signalGroup(pid, 0)) return;
        clearInterval(timer);
        watch.release();
      }, GROUP_GONE_POLL_MS);
      timer.unref();
    });
  }
  return {
    pid,
    ...streams(child),
    exited,
    hasExited: () => info !== undefined,
    stop(graceMs = 5_000) {
      deadline = Math.min(deadline, Date.now() + Math.max(0, graceMs));
      stopping ??= (async () => {
        if (!terminationSent) {
          signalGroup(pid, "SIGTERM");
          while (signalGroup(pid, 0) && Date.now() < deadline) await sleep(25);
          signalGroup(pid, "SIGKILL");
          terminationSent = true;
        }
        await boundedExit(exited);
        const verifyUntil = Date.now() + EXIT_DEADLINE_MS;
        while (signalGroup(pid, 0)) {
          if (Date.now() >= verifyUntil)
            throw new Error("Process group cleanup exceeded seven seconds");
          await sleep(25);
        }
        watch?.release();
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      })();
      void stopping.catch(() => {
        stopping = undefined;
      });
      return stopping;
    },
  };
}

/**
 * Windows has no process groups and no polite signal for a console program. The host helper runs
 * the program in a Job Object that only the helper holds, so the program exiting, this process
 * closing the helper's control channel (file descriptor 3), or this process exiting ends the
 * whole tree. A polite stop closes the program's input, which ends an agent speaking ACP over it,
 * and closes the control channel once the grace period is over. The helper exits only once the
 * tree is gone, so a stopped program no longer holds its working directory.
 *
 * `helper` is the helper executable, followed by any arguments it needs before `run`; tests stand
 * in a script that behaves as the helper does.
 */
export async function helperOwnedProcess(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  helper: readonly [string, ...string[]],
): Promise<OwnedProcess> {
  const [program, ...before] = helper;
  const child = spawn(program, [...before, "run", String(process.pid), file, ...args], {
    cwd,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams;
  quietPipes(child);
  // A helper that has exited has closed its end of the control channel.
  const control = child.stdio[3] as Writable;
  let info: ProcessExit | undefined;
  const exited = new Promise<ProcessExit>((resolve) => {
    child.once("exit", (code, signal) => {
      info = { code, signal };
      resolve(info);
    });
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) =>
      reject(new Error(`could not start '${file}': ${error.message}`, { cause: error })),
    );
  });
  const pid = child.pid as number;
  let deadline = Number.POSITIVE_INFINITY;
  let stopping: Promise<void> | undefined;
  return {
    pid,
    ...streams(child),
    exited,
    hasExited: () => info !== undefined,
    stop(graceMs = 5_000) {
      deadline = Math.min(deadline, Date.now() + Math.max(0, graceMs));
      stopping ??= (async () => {
        child.stdin.end();
        while (info === undefined && Date.now() < deadline) await sleep(25);
        // Closing the control channel has the helper end the job and wait until it is empty.
        if (info === undefined) control.end();
        try {
          await boundedExit(exited);
        } catch (error) {
          // A helper that does not answer is stopped; its job still ends the tree, if later.
          child.kill();
          throw error;
        }
        control.destroy();
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      })();
      void stopping.catch(() => {
        stopping = undefined;
      });
      return stopping;
    },
  };
}

export async function spawnOwnedProcess(
  command: readonly [string, ...string[]],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  options: OwnedProcessOptions = {},
): Promise<OwnedProcess> {
  const telemetry = devTelemetry();
  if (!telemetry.enabled || options.privateArguments)
    return startOwnedProcess(command, cwd, env, options);
  // Contributor dev telemetry: start to exit of every owned process, never its env.
  const span = telemetry.span("process.spawn", { argv: command, cwd });
  try {
    const owned = await startOwnedProcess(command, cwd, env, options);
    span.set({ pid: owned.pid });
    void owned.exited.then((exit) =>
      span.end({ code: exit.code, signal: exit.signal }, exit.code === 0 ? "ok" : "failed"),
    );
    return owned;
  } catch (error) {
    span.fail(error);
    throw error;
  }
}

async function startOwnedProcess(
  command: readonly [string, ...string[]],
  cwd: string,
  env: NodeJS.ProcessEnv,
  options: OwnedProcessOptions,
): Promise<OwnedProcess> {
  const resolved = await resolveCommand(command, env);
  return process.platform === "win32"
    ? helperOwnedProcess(resolved.file, resolved.args, cwd, env, [windowsHelperPath()])
    : posixProcess(resolved.file, resolved.args, cwd, env, options);
}
