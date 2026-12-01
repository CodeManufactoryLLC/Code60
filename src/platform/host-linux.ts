import type { HostPlatform } from "./host.js";
import { posixHost } from "./host-posix.js";

/** Linux: case-sensitive filesystems, sh as the fallback shell, XDG opener. */
export function linuxHost(arch: string): HostPlatform {
  return posixHost(
    {
      os: "linux",
      describe: (osRelease) => `Linux ${osRelease}`,
      pathKey: (path) => path,
      defaultShell: "/bin/sh",
      terminalShells: ["/bin/bash", "/bin/sh"],
      terminalShellArgs: () => [],
      toolDirectories: () => ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"],
      openCommand: (url) => ({ file: "xdg-open", args: [url] }),
      guardsUserFolders: false,
    },
    arch,
  );
}
