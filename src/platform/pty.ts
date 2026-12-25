import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { userInfo } from "node:os";
import { basename, isAbsolute } from "node:path";
import type { Duplex, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { type HostPlatform, isHostOs, runningAdapter } from "./host.js";
import { windowsHelperPath } from "./win32-helper.js";

/** Refuses an operating system with no PTY helper; Windows has one in the host helper. */
function assertPtyPlatform(os: string = process.platform): void {
  if (!isHostOs(os)) throw new Error("Code60 supports macOS, Linux and Windows only");
}

interface PtyExit {
  code: number | null;
  signal: string | null;
}

export interface OwnedPty {
  readonly pid: number;
  readonly shell: string;
  /** Settles once the helper has taken the input, so a caller waits instead of piling it up. */
  write(data: string): Promise<void>;
  resize(cols: number, rows: number): void;
  onData(listener: (chunk: string) => void): () => void;
  readonly exited: Promise<PtyExit>;
  hasExited(): boolean;
  stop(graceMs?: number): Promise<void>;
}

export interface SpawnPtyOptions {
  cwd: string;
  cols: number;
  rows: number;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedShell {
  file: string;
  args: string[];
  name: string;
}

const EXIT_DEADLINE_MS = 7_000;
const STARTUP_DEADLINE_MS = 5_000;
const MIN_COLS = 2;
const MAX_COLS = 500;
const MIN_ROWS = 1;
const MAX_ROWS = 200;

export function clampDimensions(cols: number, rows: number): { cols: number; rows: number } {
  const safeCols = Number.isFinite(cols) ? Math.trunc(cols) : 80;
  const safeRows = Number.isFinite(rows) ? Math.trunc(rows) : 24;
  return {
    cols: Math.max(MIN_COLS, Math.min(MAX_COLS, safeCols)),
    rows: Math.max(MIN_ROWS, Math.min(MAX_ROWS, safeRows)),
  };
}

/**
 * Writes to a stream and settles once the stream has taken the data: at once while it is below
 * its buffer limit, otherwise when it drains or closes, or when `ended` aborts. A shell that is
 * not reading would otherwise let a large paste pile up in the backend (#685), and a helper that
 * exits with its stdin pipe still open must not leave a write waiting.
 */
export function writeWithBackpressure(
  stream: Writable,
  data: string,
  ended?: AbortSignal,
): Promise<void> {
  if (stream.destroyed || ended?.aborted || stream.write(data)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      stream.off("drain", done);
      stream.off("close", done);
      ended?.removeEventListener("abort", done);
      resolve();
    };
    stream.on("drain", done);
    stream.on("close", done);
    ended?.addEventListener("abort", done, { once: true });
  });
}

function executableFile(path: string | undefined | null): path is string {
  if (!path || !isAbsolute(path) || path.includes("\0")) return false;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The program that hosts a terminal, and the arguments it takes before the size and shell: the
 * POSIX `forkpty` helper, or the Windows host helper's ConPTY mode. Both speak one protocol.
 */
function ptyHelper(): { file: string; args: string[] } {
  assertPtyPlatform();
  if (process.platform === "win32") return { file: windowsHelperPath(), args: ["pty"] };
  return { file: posixPtyHelper(), args: [] };
}

function posixPtyHelper(): string {
  const candidates = [
    fileURLToPath(new URL("./code60-pty", import.meta.url)),
    fileURLToPath(new URL("../../dist/platform/code60-pty", import.meta.url)),
  ];
  const found = candidates.find((candidate) => executableFile(candidate));
  if (!found) {
    throw new Error(
      "POSIX PTY helper binary is missing. Run `npm run build` to compile native/posix/code60-pty.c.",
    );
  }
  return found;
}

export function resolveUserShell(
  env: NodeJS.ProcessEnv = process.env,
  host: HostPlatform = runningAdapter(),
  options: {
    accountShell?: () => string | null;
    isExecutable?: (path: string) => boolean;
  } = {},
): ResolvedShell {
  const check = options.isExecutable ?? executableFile;
  const login =
    options.accountShell ??
    (() => {
      try {
        return userInfo().shell;
      } catch {
        return null;
      }
    });
  const candidates = [env.SHELL, login(), ...host.terminalShells];
  const shell = candidates.find((entry): entry is string =>
    Boolean(entry && isAbsolute(entry) && !entry.includes("\0") && check(entry)),
  );
  if (!shell) throw new Error("No executable shell found");
  const name = basename(shell);
  return { file: shell, args: [...host.terminalShellArgs(name)], name };
}

function ptyEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  // Never trap an interactive user shell with a test/devcontainer null-device Git config or
  // disabled prompts.
  const nullDevices = ["/dev/null", runningAdapter().nullDevice, "NUL"];
  if (next.GIT_CONFIG_GLOBAL && nullDevices.includes(next.GIT_CONFIG_GLOBAL))
    delete next.GIT_CONFIG_GLOBAL;
  if (next.GIT_TERMINAL_PROMPT === "0") delete next.GIT_TERMINAL_PROMPT;
  next.TERM = "xterm-256color";
  next.COLORTERM = "truecolor";
  if (!next.CLICOLOR) next.CLICOLOR = "1";
  if (!next.LANG && !next.LC_ALL) next.LANG = "en_US.UTF-8";
  if (!next.PROMPT_DIRTRIM) next.PROMPT_DIRTRIM = "2";
  return next;
}

async function boundedExit(exited: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Owned PTY cleanup exceeded seven seconds")),
          EXIT_DEADLINE_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function spawnOwnedPty(options: SpawnPtyOptions): Promise<OwnedPty> {
  assertPtyPlatform();
  const { cols, rows } = clampDimensions(options.cols, options.rows);
  const env = options.env ?? process.env;
  const shell = resolveUserShell(env);
  const helper = ptyHelper();
  const child: ChildProcess = spawn(
    helper.file,
    [...helper.args, String(cols), String(rows), shell.file, ...shell.args],
    {
      cwd: options.cwd,
      env: ptyEnvironment(env),
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const stdin = child.stdin;
  const stdout = child.stdout;
  const stderr = child.stderr;
  const control = child.stdio[3] as Duplex | null | undefined;
  if (!stdin || !stdout || !stderr || !control) {
    child.kill("SIGKILL");
    throw new Error("PTY helper did not provide expected stdio streams");
  }
  stdin.on("error", () => {});
  control.on("error", () => {});

  let stderrText = "";
  stderr.on("data", (chunk: Buffer) => {
    if (stderrText.length < 4096) stderrText += chunk.toString("utf8");
  });

  let info: PtyExit | undefined;
  let exitResolve!: (value: PtyExit) => void;
  const exited = new Promise<PtyExit>((resolve) => {
    exitResolve = resolve;
  });
  // Aborts when the PTY has exited, so input still waiting on stdin settles then.
  const ended = new AbortController();
  const finish = (value: PtyExit) => {
    if (info !== undefined) return;
    info = value;
    exitResolve(value);
    ended.abort();
  };
  // The helper writes the shell's last output to stdout and then the exit frame to the control
  // channel. Report the exit only after stdout has ended, so that output is not dropped.
  let stdoutEnded = false;
  let reported: PtyExit | undefined;
  const finishAfterOutput = (value: PtyExit) => {
    reported ??= value;
    if (stdoutEnded) finish(reported);
  };

  let readyResolve!: (pid: number) => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<number>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  ready.catch(() => {});

  let pending = "";
  let gotReady = false;
  control.on("data", (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    if (pending.length > 8 * 1024) {
      control.destroy();
      return;
    }
    for (;;) {
      const end = pending.indexOf("\n");
      if (end < 0) break;
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      try {
        const value = JSON.parse(line) as Record<string, unknown>;
        if (!gotReady) {
          if (
            value.version !== 1 ||
            typeof value.pid !== "number" ||
            !Number.isSafeInteger(value.pid) ||
            value.pid <= 0
          )
            throw new Error("Invalid PTY helper handshake");
          gotReady = true;
          readyResolve(value.pid);
        } else if (value.stopped === true) {
          const code =
            typeof value.exit === "number" && Number.isSafeInteger(value.exit) ? value.exit : null;
          const signal = typeof value.signal === "string" ? value.signal : null;
          finishAfterOutput({ code, signal });
        }
      } catch {
        if (!gotReady) readyReject(new Error("Invalid PTY helper handshake"));
      }
    }
  });

  const helperExited = new Promise<void>((resolve) => {
    child.once("error", (error) => {
      readyReject(new Error(`Could not start PTY helper: ${error.message}`));
      finish({ code: null, signal: null });
      resolve();
    });
    child.once("exit", (code, signal) => {
      if (!gotReady) {
        const detail = stderrText.trim();
        readyReject(
          new Error(detail || `PTY helper exited before startup (${signal ?? code ?? "unknown"})`),
        );
      }
      const settle = () => {
        finish(reported ?? { code: code === 0 ? null : code, signal });
        resolve();
      };
      // Normally stdout ends first; a stuck pipe must not hold the exit forever.
      if (stdoutEnded) setTimeout(settle, 25);
      else {
        stdout.once("close", settle);
        setTimeout(settle, 1_000).unref?.();
      }
    });
  });

  const startup = setTimeout(
    () => readyReject(new Error("PTY helper startup exceeded five seconds")),
    STARTUP_DEADLINE_MS,
  );

  let pid: number;
  try {
    pid = await ready;
  } catch (error) {
    child.kill("SIGKILL");
    await boundedExit(helperExited).catch(() => {});
    throw error;
  } finally {
    clearTimeout(startup);
  }

  const listeners = new Set<(chunk: string) => void>();
  const decoder = new StringDecoder("utf8");
  stdout.on("data", (chunk: Buffer) => {
    const text = decoder.write(chunk);
    if (!text) return;
    for (const listener of listeners) {
      try {
        listener(text);
      } catch {
        // Isolate subscriber errors from PTY stream handling.
      }
    }
  });
  stdout.on("end", () => {
    const tail = decoder.end();
    for (const listener of tail ? listeners : []) {
      try {
        listener(tail);
      } catch {
        // Ignore subscriber error on stream end.
      }
    }
    stdoutEnded = true;
    if (reported) finish(reported);
  });

  let stopping: Promise<void> | undefined;
  return {
    pid,
    shell: shell.name,
    write(data: string) {
      if (info !== undefined) return Promise.resolve();
      return writeWithBackpressure(stdin, data, ended.signal);
    },
    resize(nextCols: number, nextRows: number) {
      if (info !== undefined || control.destroyed) return;
      const dims = clampDimensions(nextCols, nextRows);
      control.write(`resize ${dims.cols} ${dims.rows}\n`);
    },
    onData(listener: (chunk: string) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    exited,
    hasExited: () => info !== undefined,
    stop() {
      stopping ??= (async () => {
        // Keep the control channel open: closing it makes the helper skip its exit frame.
        if (!control.destroyed) control.write("stop\n");
        try {
          await boundedExit(helperExited);
        } catch {
          child.kill("SIGKILL");
          await boundedExit(helperExited).catch(() => {});
        }
        stdin.destroy();
        stdout.destroy();
        stderr.destroy();
        control.destroy();
        listeners.clear();
      })();
      return stopping;
    },
  };
}
