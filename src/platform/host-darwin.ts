import type { HostPlatform } from "./host.js";
import { posixHost, toolOutput } from "./host-posix.js";
import { darwinOpenPath, darwinOpenWith, runsAsProgram } from "./open-with.js";

/**
 * Working directories from `lsof`, whose field output names each process (`p<pid>`) and then
 * each file asked for (`n<path>`); here the only file is the working directory.
 */
async function lsofWorkingDirectories(pids: readonly number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  if (pids.length === 0) return found;
  const output = await toolOutput("/usr/sbin/lsof", [
    "-a",
    "-d",
    "cwd",
    "-Fn",
    "-p",
    pids.join(","),
  ]);
  let pid: number | undefined;
  for (const line of (output ?? "").split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== undefined && pids.includes(pid))
      found.set(pid, line.slice(1));
  }
  return found;
}

/** macOS: case-insensitive default filesystem, zsh as the account shell, Homebrew tool paths. */
export function darwinHost(arch: string): HostPlatform {
  return posixHost(
    {
      os: "darwin",
      describe: (osRelease) => `macOS (Darwin ${osRelease})`,
      // APFS is case-insensitive by default, so two spellings can name one checkout.
      pathKey: (path) => path.toLowerCase(),
      defaultShell: "/bin/zsh",
      terminalShells: ["/bin/zsh", "/bin/bash", "/bin/sh"],
      // Terminal apps on macOS start login shells, which is where users configure their PATH.
      terminalShellArgs: (name) => (name === "zsh" || name === "bash" ? ["-l"] : []),
      toolDirectories: () => [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ],
      openCommand: (url) => ({ file: "/usr/bin/open", args: [url] }),
      openPath: darwinOpenPath(),
      openWith: darwinOpenWith(),
      runsAsProgram: (path, entry) => runsAsProgram("darwin", path, entry),
      // macOS registers login items through its own service; there is no file to write.
      autostartEntry: () => null,
      guardsUserFolders: true,
      workingDirectories: lsofWorkingDirectories,
    },
    arch,
  );
}
