import { posix } from "node:path";
import { xdgHome } from "./code60-paths.js";
import type { HostPlatform } from "./host.js";
import { posixHost } from "./host-posix.js";

/**
 * One argument of a desktop entry `Exec` line (XDG Desktop Entry Specification): quoted, with the
 * characters that are special inside quotes escaped, and `%` doubled so it is not a field code.
 */
function desktopExecArgument(argument: string): string {
  if (/[\0\r\n\\]/.test(argument)) throw new Error("Unsafe autostart command");
  // Backslashes are refused above; they are escaped here as well so the quoting never depends on it.
  return `"${argument.replace(/[\\"`$]/g, "\\$&").replace(/%/g, "%%")}"`;
}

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
      autostartEntry: (env, command) => ({
        // Linux paths, whichever system this adapter is described on.
        path: posix.join(xdgHome(env, "XDG_CONFIG_HOME", posix), "autostart", "code60.desktop"),
        contents: [
          "[Desktop Entry]",
          "Type=Application",
          "Name=Code60",
          `Exec=${command.map(desktopExecArgument).join(" ")}`,
          "Terminal=false",
          "X-GNOME-Autostart-enabled=true",
          "",
        ].join("\n"),
      }),
      guardsUserFolders: false,
    },
    arch,
  );
}
