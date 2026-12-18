import { lstat, realpath } from "node:fs/promises";

export async function workflowDirectoryIdentity(path: string): Promise<string> {
  const canonical = await realpath(path);
  const stat = await lstat(canonical, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Workflow directory is unavailable");
  return `${canonical}:${stat.dev}:${stat.ino}`;
}
