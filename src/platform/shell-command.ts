import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { DiagnosticTail, diagnosticMessage } from "./diagnostics.js";
import { type HostPlatform, hostPlatform } from "./host.js";
import { type OwnedProcess, spawnOwnedProcess } from "./process.js";

/** Most bytes kept from the end of each of stdout and stderr of one command line. */
export const SHELL_OUTPUT_BYTES = 4 * 1024;
/** How long output may still arrive after the shell itself exited, before the rest is stopped. */
const DRAIN_MS = 2_000;
/** Grace a stopped command gets before its process tree is forced to end. */
const STOP_GRACE_MS = 1_000;

export interface ShellCommandOptions {
  cwd: string;
  /** The time limit: a command still running after this long is stopped and counts as failed. */
  timeoutMs: number;
  /** Stops the command, for example when its workflow pauses or Code60 stops. */
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** Tests replace the host and the process start. */
  host?: Pick<HostPlatform, "shellCommand">;
  spawn?: typeof spawnOwnedProcess;
}

export interface ShellCommandResult {
  /** The shell's exit code; null when it did not start, was stopped or ended by a signal. */
  exitCode: number | null;
  /** Milliseconds from the start to the end of the command. */
  durationMs: number;
  /** It ran past its time limit and was stopped. */
  timedOut: boolean;
  /** `signal` stopped it before it ended. */
  cancelled: boolean;
  /**
   * The end of what it wrote, stdout then stderr, or why it could not start. Credentials are
   * redacted on a best-effort basis; the text is still the command's own and must be handled as
   * untrusted data.
   */
  output: string;
}

/**
 * Runs one saved command line (such as a project's check command) through the host's script shell
 * in `cwd`, as an owned process tree with its input closed, and stops the whole tree when it runs
 * past `timeoutMs` or `signal` aborts. It never throws: a command that cannot start is reported
 * with a null exit code and the reason as its output.
 */
export async function runShellCommand(
  line: string,
  options: ShellCommandOptions,
): Promise<ShellCommandResult> {
  const started = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - started));
  const ended = (fields: Partial<ShellCommandResult>): ShellCommandResult => ({
    exitCode: null,
    durationMs: elapsed(),
    timedOut: false,
    cancelled: false,
    output: "",
    ...fields,
  });
  if (options.signal?.aborted) return ended({ cancelled: true });
  let child: OwnedProcess;
  try {
    const command = (options.host ?? hostPlatform()).shellCommand(line);
    child = await (options.spawn ?? spawnOwnedProcess)(
      command,
      options.cwd,
      options.env ?? process.env,
    );
  } catch (error) {
    return ended({ output: `The command could not start: ${diagnosticMessage(error)}` });
  }
  child.stdin.end();
  const stdout = new DiagnosticTail(SHELL_OUTPUT_BYTES);
  const stderr = new DiagnosticTail(SHELL_OUTPUT_BYTES);
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  // Listened for from the start, so an end that comes before the exit is not missed.
  const streamsEnded = Promise.all(
    [child.stdout, child.stderr].map((stream) =>
      stream.readableEnded ? undefined : once(stream, "end").catch(() => {}),
    ),
  ).then(() => true);
  const output = () =>
    [stdout.toString(), stderr.toString()]
      .map((text) => text.trimEnd())
      .filter(Boolean)
      .join("\n");

  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = <T>(ms: number, value: T) =>
    new Promise<T>((resolve) => {
      timers.push(setTimeout(() => resolve(value), Math.max(0, ms)));
    });
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<"cancelled">((resolve) => {
    onAbort = () => resolve("cancelled");
    options.signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const outcome = await Promise.race([
      child.exited,
      after(options.timeoutMs, "timeout" as const),
      aborted,
    ]);
    if (outcome === "timeout" || outcome === "cancelled") {
      await child.stop(STOP_GRACE_MS).catch(() => {});
      return ended({
        timedOut: outcome === "timeout",
        cancelled: outcome === "cancelled",
        output: output(),
      });
    }
    // Something the shell started may still hold its output open; it is given a moment, then
    // stopped with the rest of the tree.
    const drained = await Promise.race([streamsEnded, after(DRAIN_MS, false)]);
    if (!drained) await child.stop(0).catch(() => {});
    return ended({ exitCode: outcome.code, output: output() });
  } finally {
    for (const timer of timers) clearTimeout(timer);
    if (onAbort) options.signal?.removeEventListener("abort", onAbort);
  }
}
