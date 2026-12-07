import { once } from "node:events";
import { spawnOwnedProcess } from "../../../platform/index.js";

/** How long one `openspec` command may run before it is stopped. */
export const COMMAND_TIMEOUT_MS = 60_000;
/** Most output kept from each of stdout and stderr of one command; the rest is dropped. */
export const OUTPUT_BYTES = 4 * 1024 * 1024;

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs one program and collects its output; tests pass a fake. */
export type CommandRunner = (
  command: readonly [string, ...string[]],
  cwd: string,
  env: NodeJS.ProcessEnv,
) => Promise<CommandResult>;

/**
 * Runs a program with an argument array (never a shell) through `src/platform`, so Windows npm
 * shims and process trees are handled the same way as for agents. Stopped after
 * `COMMAND_TIMEOUT_MS`; input is closed at once so a prompt can never wait for an answer.
 * Tests pass a fake `spawn`.
 */
export const commandRunner =
  (spawn: typeof spawnOwnedProcess = spawnOwnedProcess): CommandRunner =>
  async (command, cwd, env) => {
    const child = await spawn(command, cwd, env);
    child.stdin.end();
    const collect = (stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (chunk: Buffer) => {
        if (size >= OUTPUT_BYTES) return;
        chunks.push(chunk.subarray(0, OUTPUT_BYTES - size));
        size += chunk.length;
      });
      return () => Buffer.concat(chunks).toString("utf8");
    };
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), COMMAND_TIMEOUT_MS);
    });
    try {
      // Output can still be arriving when the program exits; wait for both streams to end.
      const finished = Promise.all([
        child.exited,
        once(child.stdout, "end"),
        once(child.stderr, "end"),
      ]).then(([exit]) => exit);
      const exit = await Promise.race([finished, timedOut]);
      if (exit === "timeout") {
        await child.stop(1_000);
        throw new Error(`${command[0]} did not finish within ${COMMAND_TIMEOUT_MS / 1000} seconds`);
      }
      return { code: exit.code, stdout: stdout(), stderr: stderr() };
    } finally {
      clearTimeout(timer);
    }
  };

/** Runs real programs; the default for `HostOpenSpec`. */
export const runCommand: CommandRunner = commandRunner();
