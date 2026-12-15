import { hostPlatform } from "./host.js";
import { spawnOwnedProcess } from "./process.js";

export interface ShellCommandResult {
  /** The command's exit code; null when it was stopped or a signal ended it. */
  exitCode: number | null;
  /** The end of what it printed: standard output and standard error, as they arrived. */
  output: string;
  /** True when it ran past its time limit and was stopped. */
  timedOut: boolean;
  durationMs: number;
}

export interface ShellCommandOptions {
  cwd: string;
  /** The command and everything it started are stopped once it has run this long. */
  timeoutMs: number;
  /** Stops the command and everything it started when it aborts. */
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** Characters of output kept, counted from the end; 16 384 when absent. */
  outputLimit?: number;
}

/** How long a stopped command may take to end before its process tree is killed. */
const STOP_GRACE_MS = 2_000;

/**
 * Runs one command line through the host's script shell, as a process tree this process owns.
 * The command gets no input. It ends by itself, at its time limit or when `signal` aborts, and
 * in each case the whole tree is gone before the result is returned. Rejects only when the
 * shell could not be started or its tree could not be stopped.
 */
export async function runShellCommand(
  commandLine: string,
  options: ShellCommandOptions,
): Promise<ShellCommandResult> {
  const host = hostPlatform();
  const limit = options.outputLimit ?? 16_384;
  const started = performance.now();
  const child = await spawnOwnedProcess(
    [host.scriptShell, ...host.scriptShellArgs(commandLine)],
    options.cwd,
    options.env ?? process.env,
  );
  child.stdin.end();
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (text: string) => {
      output = (output + text).slice(-limit);
    });
  }
  let timedOut = false;
  // A failed stop is reported by the stop below, which every path reaches.
  const stop = () => void child.stop(STOP_GRACE_MS).catch(() => {});
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, options.timeoutMs);
  options.signal?.addEventListener("abort", stop, { once: true });
  if (options.signal?.aborted) stop();
  try {
    const exit = await child.exited;
    return {
      exitCode: timedOut ? null : exit.code,
      output,
      timedOut,
      durationMs: Math.round(performance.now() - started),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
    // Ends whatever the command left running, and waits until its tree is gone.
    await child.stop(STOP_GRACE_MS);
  }
}
