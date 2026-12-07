import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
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

async function posixProcess(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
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
): Promise<OwnedProcess> {
  const telemetry = devTelemetry();
  if (!telemetry.enabled) return startOwnedProcess(command, cwd, env);
  // Contributor dev telemetry (SEC-3.3): start to exit of every owned process, never its env.
  const span = telemetry.span("process.spawn", { argv: command, cwd });
  try {
    const owned = await startOwnedProcess(command, cwd, env);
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
): Promise<OwnedProcess> {
  const resolved = await resolveCommand(command, env);
  return process.platform === "win32"
    ? helperOwnedProcess(resolved.file, resolved.args, cwd, env, [windowsHelperPath()])
    : posixProcess(resolved.file, resolved.args, cwd, env);
}
