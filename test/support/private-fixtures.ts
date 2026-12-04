import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** A tool that ships with Windows, by its full path so the search path cannot replace it. */
export const windowsTool = (name: string) =>
  join(process.env.SystemRoot ?? "C:\\Windows", "System32", `${name}.exe`);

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
