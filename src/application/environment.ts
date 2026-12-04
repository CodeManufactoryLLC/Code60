import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import {
  hostPlatform,
  hostPlatformFor,
  mergeSearchPath,
  setEnvironmentPath,
  userHome,
} from "../platform/index.js";

interface PathOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Operating system to resolve for; defaults to the one this process runs on. */
  platform?: string;
  accountShell?: () => string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

function loginShell(): string | null {
  try {
    return userInfo().shell;
  } catch {
    return null;
  }
}

function absolute(value: string | undefined | null): value is string {
  return Boolean(value && isAbsolute(value) && !value.includes("\0"));
}

/** Desktop-only: recover executable search paths without importing shell credentials. */
export async function desktopPath(options: PathOptions = {}): Promise<string> {
  const env = options.env ?? process.env;
  const home = options.home ?? (absolute(userHome(env)) ? userHome(env) : homedir());
  const host = options.platform ? hostPlatformFor(options.platform) : hostPlatform();
  const accountShell = absolute(env.SHELL) ? null : (options.accountShell ?? loginShell)();
  const shell = absolute(env.SHELL)
    ? env.SHELL
    : absolute(accountShell)
      ? accountShell
      : host.defaultShell;
  const recovered = await shellPath(shell, home, env, options).catch(() => undefined);
  const paths = [
    ...(recovered ?? "").split(delimiter),
    ...(env.PATH ?? "").split(delimiter),
    join(home, ".local/bin"),
    join(home, "bin"),
    ...host.toolDirectories(home),
  ];
  return mergeSearchPath(paths);
}

/**
 * Desktop-only: give `env` (the backend's own `process.env` in production) the recovered search
 * path. Finder and the Dock start apps with only the system directories on PATH, so without this
 * agents launched by bare name (`opencode`, `claude`) fail with ENOENT.
 */
export async function adoptDesktopPath(
  env: NodeJS.ProcessEnv,
  options: Omit<PathOptions, "env"> = {},
): Promise<void> {
  setEnvironmentPath(env, await desktopPath({ ...options, env }));
}

function shellPath(
  shell: string,
  home: string,
  env: NodeJS.ProcessEnv,
  options: PathOptions,
): Promise<string | undefined> {
  if (options.signal?.aborted) return Promise.resolve(undefined);
  const marker = `CODE60_PATH_${randomUUID()}`;
  const begin = `${marker}_BEGIN\n`;
  const end = `${marker}_END\n`;
  // Fixed commands only: never interpolate project paths or agent commands into a shell.
  // Absolute utilities also work when Finder supplies no useful PATH.
  const command = hostPlatform().searchPathProbe(marker);
  return new Promise((resolve) => {
    const child = spawn(shell, ["-ilc", command], {
      cwd: home,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let settled = false;
    let bytes = 0;
    const output: Buffer[] = [];
    const timer = setTimeout(() => finish(), options.timeoutMs ?? 3_000);
    const abort = () => finish();
    function finish(path?: string): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      // Kill the entire probe group, including background jobs from shell startup files.
      // This probe owns no user work and must never delay startup or shutdown.
      if (child.pid) hostPlatform().forceStopTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve(path);
    }
    const collect = (chunk: Buffer, keep: boolean) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > (options.maxOutputBytes ?? 64 * 1024)) finish();
      else if (keep) output.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => collect(chunk, true));
    child.stderr.on("data", (chunk: Buffer) => collect(chunk, false));
    child.once("error", () => finish());
    child.once("close", (code) => {
      if (settled) return;
      const text = Buffer.concat(output).toString("utf8");
      const start = text.indexOf(begin);
      const stop = text.indexOf(end, start + begin.length);
      const path = text.slice(start + begin.length, stop).replace(/\n$/, "");
      finish(code === 0 && start >= 0 && stop >= 0 && !/[\r\n\0]/.test(path) ? path : undefined);
    });
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) finish();
  });
}
