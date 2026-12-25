import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The Windows host helper (`native/windows/code60-host.cpp`): a
 * standalone executable for what Node cannot ask Windows itself. `scripts/build-native.mjs`
 * builds it into `dist/platform`. Each call is one short-lived process with an argument array,
 * never a shell string.
 */
export function windowsHelperPath(
  resourcesPath: string | undefined = (process as { resourcesPath?: string }).resourcesPath,
): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // Next to the compiled module in dist/platform, or in dist/platform when running from source.
  // The packaged desktop shell is bundled into its archive, where no program can run from; there
  // the helper is the one in the backend tree beside it.
  for (const candidate of [
    join(here, "code60-host.exe"),
    join(here, "..", "..", "dist", "platform", "code60-host.exe"),
    ...(resourcesPath
      ? [join(resourcesPath, "backend", "dist", "platform", "code60-host.exe")]
      : []),
  ])
    if (existsSync(candidate)) return candidate;
  throw new Error(
    "The Code60 Windows host helper is missing. Run 'node scripts/build-native.mjs' with Microsoft C++ Build Tools and a Windows SDK installed.",
  );
}

/** Errors the helper reports as Windows error numbers, as the Node error codes callers expect. */
function helperError(message: string): Error {
  const number = /\(Windows error (\d+)\)/.exec(message)?.[1];
  const code =
    number === "2" || number === "3"
      ? "ENOENT"
      : number === "5"
        ? "EACCES"
        : number === "32" || number === "33"
          ? "EBUSY"
          : number === "80" || number === "183"
            ? "EEXIST"
            : undefined;
  return Object.assign(new Error(message), code ? { code } : {});
}

const failure = (error: unknown, stderr: string | undefined) =>
  helperError(
    stderr?.trim() || (error instanceof Error ? error.message : "Windows helper operation failed"),
  );

const options = {
  encoding: "utf8",
  maxBuffer: 64 * 1024,
  timeout: 7_000,
  windowsHide: true,
} as const;

/**
 * Runs one helper operation to completion and returns what it printed. `helper` replaces the
 * built executable only in tests, which stand in a program that reports the way the helper does.
 */
export function runWindowsHelper(args: readonly string[], helper?: string): string {
  try {
    return execFileSync(helper ?? windowsHelperPath(), [...args], {
      ...options,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    throw failure(error, (error as { stderr?: Buffer | string }).stderr?.toString());
  }
}

/** {@link runWindowsHelper} without blocking the event loop while the helper runs. */
export function runWindowsHelperAsync(
  args: readonly string[],
  helper?: string,
  timeoutMs: number = options.timeout,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let file: string;
    try {
      file = helper ?? windowsHelperPath();
    } catch (error) {
      reject(failure(error, undefined));
      return;
    }
    execFile(file, [...args], { ...options, timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) reject(failure(error, stderr));
      else resolve(stdout);
    });
  });
}
