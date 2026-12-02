import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

export interface ChildProcess {
  pid: number;
  command: string;
}

const run = promisify(execFile);

async function posixChildren(parent: number): Promise<ChildProcess[]> {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,command="]);
  const children: ChildProcess[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match || Number(match[2]) !== parent) continue;
    const command = match[3] ?? "";
    if (/^(?:\S*\/)?ps\s/.test(command)) continue;
    children.push({ pid: Number(match[1]), command });
  }
  return children;
}

/** Windows has no ps: ask the process table through the system's own PowerShell. */
async function windowsChildren(parent: number): Promise<ChildProcess[]> {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
  const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await run(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${parent}" | ForEach-Object { '{0}|{1}|{2}' -f $_.ProcessId, $_.Name, $_.CommandLine }`,
    ],
    { windowsHide: true },
  );
  const children: ChildProcess[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^(\d+)\|([^|]*)\|(.*)$/.exec(line);
    if (!match) continue;
    // The PowerShell doing the listing, and the console host Windows starts beside it.
    if (/^(?:powershell|conhost)\.exe$/i.test(match[2] ?? "")) continue;
    children.push({ pid: Number(match[1]), command: match[3] || (match[2] ?? "") });
  }
  return children;
}

/** Direct children of a process (default: this one), excluding the ps used to list them. */
export async function childProcesses(parent = process.pid): Promise<ChildProcess[]> {
  return process.platform === "win32" ? windowsChildren(parent) : posixChildren(parent);
}

/** Children present now that were not in the earlier snapshot. */
export function leakedChildren(before: ChildProcess[], after: ChildProcess[]) {
  const known = new Set(before.map((child) => child.pid));
  return after.filter((child) => !known.has(child.pid));
}

/** Throw, naming each process, if a test left a child process running. */
export async function expectNoLeakedChildren(before: ChildProcess[]) {
  const leaked = leakedChildren(before, await childProcesses());
  if (leaked.length)
    throw new Error(
      `Test leaked ${leaked.length} child process(es): ${leaked.map((child) => `${child.pid} ${child.command}`).join("; ")}`,
    );
}
