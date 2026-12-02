import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrivateDirectory } from "../../src/platform/index.js";

/** A tool that ships with Windows, by its full path so the search path cannot replace it. */
export const windowsTool = (name: string) =>
  join(process.env.SystemRoot ?? "C:\\Windows", "System32", `${name}.exe`);

/**
 * A new private directory in the system's temporary folder, by its real path. `mkdtemp` is not
 * enough on Windows: its directory inherits the temporary folder's access list, which can grant
 * the administrators group, so nothing made inside it is owner-only. The port's private
 * directory is 0700 on POSIX, as `mkdtemp` makes it, and protected and inheritable on Windows.
 */
export async function privateTemporaryDirectory(
  prefix: string,
  parent: string = tmpdir(),
): Promise<string> {
  // Six random characters, as mkdtemp adds, so socket paths made inside stay as short. The
  // directory is made exclusively, so a collision fails rather than sharing a directory.
  const path = join(parent, `${prefix}${randomBytes(3).toString("hex")}`);
  await createPrivateDirectory(path);
  return realpath(path);
}

/** The security identifier of the account running this suite, from a tool that ships with Windows. */
export function currentWindowsUser(): string {
  const line = execFileSync(windowsTool("whoami"), ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
    windowsHide: true,
  });
  const sid = /"(S-\d+(?:-\d+)+)"/.exec(line)?.[1];
  if (!sid) throw new Error(`Cannot read the current account from: ${line}`);
  return sid;
}

/**
 * Replaces a file's or directory's owner and whole access list with an exact security
 * descriptor, through PowerShell rather than the host helper, so tests check the adapter against
 * objects it did not make. Editing the list is not enough: an elevated runner gives new temporary
 * files explicit entries from its token, including one for the administrators group, which
 * removing inherited entries leaves in place. The path and descriptor travel in the environment,
 * so no shell parses them.
 */
export function secureWindowsFile(path: string, sddl: string): void {
  execFileSync(
    join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$acl = Get-Acl -LiteralPath $env:CODE60_ACL_PATH; $acl.SetSecurityDescriptorSddlForm($env:CODE60_ACL_SDDL); Set-Acl -LiteralPath $env:CODE60_ACL_PATH -AclObject $acl",
    ],
    {
      env: { ...process.env, CODE60_ACL_PATH: path, CODE60_ACL_SDDL: sddl },
      stdio: "ignore",
      windowsHide: true,
    },
  );
}

/**
 * Read, write and delete-child rights (`FILE_GENERIC_READ | FILE_GENERIC_WRITE |
 * FILE_DELETE_CHILD`). The host helper reads adding an entry to a directory as a sticky
 * directory allows it, so a directory is writable by others, as mode 0777 without the sticky bit
 * makes it, only when they may also remove what it holds.
 */
const READ_WRITE_DELETE_CHILD = "0x1201df";

/**
 * Lets everyone change `path`, the Windows form of a group- or world-writable mode: the current
 * user owns it with full control, and the Everyone group may read, write and, in a directory,
 * remove entries.
 */
export function windowsWritableByOthers(path: string): void {
  const user = currentWindowsUser();
  secureWindowsFile(path, `O:${user}D:P(A;;FA;;;${user})(A;;${READ_WRITE_DELETE_CHILD};;;WD)`);
}

/**
 * Lets everyone read `path`, the Windows form of mode 0755 or 0644: the current user owns it with
 * full control, and the Everyone group may read it.
 */
export function windowsReadableByOthers(path: string): void {
  const user = currentWindowsUser();
  secureWindowsFile(path, `O:${user}D:P(A;;FA;;;${user})(A;;FR;;;WD)`);
}

/**
 * The link type that makes a link to a directory without privileges: a junction on Windows,
 * which needs neither elevation nor Developer Mode, and a symbolic link elsewhere.
 */
export const DIRECTORY_LINK = process.platform === "win32" ? "junction" : "dir";
