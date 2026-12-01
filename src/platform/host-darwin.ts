import type { HostPlatform } from "./host.js";
import { posixHost } from "./host-posix.js";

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
      // macOS registers login items through its own service; there is no file to write.
      autostartEntry: () => null,
      guardsUserFolders: true,
    },
    arch,
  );
}
