/** Portable existence check. It does not establish ownership of the process. */
export function runtimeProcessExists(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2 ** 31 - 1)
    throw new Error("Runtime process ownership is unavailable; inspect retained state");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ESRCH") return false;
    throw new Error("Runtime process ownership is unavailable; inspect retained state");
  }
}
