// Helpers shared by the packaged desktop tests (layer L2).
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const windows = process.platform === "win32";

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
export const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
export const until = async (description, check, budgetMs) => {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((done) => setTimeout(done, 200));
  }
};
export const within = (promise, description, budgetMs) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), budgetMs);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/**
 * The command line for one launch of the packaged app. Electron keeps its single-instance lock in
 * the user data folder, and on macOS and Windows that folder is found from the account rather
 * than from HOME, so a run that did not name its own would hand over to a Code60 already running
 * on the machine and end at once (or, given `--quit`, quit that one). Every launch in a run names
 * the same folder, so a quit request reaches the app the run started and nothing else.
 */
export function launchArguments({ userData, platform = process.platform, extra = [] }) {
  // Chromium's own sandbox needs a privileged helper that an unpacked CI build does not have.
  return [
    ...(platform === "linux" ? ["--no-sandbox"] : []),
    `--user-data-dir=${userData}`,
    ...extra,
  ];
}

/**
 * A private home for one run. With `xdg`, Code60's folders are named outright; without it they
 * fall where the operating system puts them, which on Windows is under the profile's application
 * data folders: the places an uninstall must leave alone.
 */
export async function isolatedHome({ xdg }) {
  const home = await mkdtemp(join(tmpdir(), "code60-desktop-smoke-"));
  // A minimal system search path, and on Windows the profile folders a process expects.
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const env = {
    ...(windows
      ? {
          SystemRoot: systemRoot,
          PATH: `${join(systemRoot, "System32")};${systemRoot}`,
          USERPROFILE: home,
          APPDATA: join(home, "AppData", "Roaming"),
          LOCALAPPDATA: join(home, "AppData", "Local"),
          TEMP: join(home, "Temp"),
          TMP: join(home, "Temp"),
        }
      : { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }),
    HOME: home,
    ...(xdg
      ? {
          XDG_CONFIG_HOME: join(home, "config"),
          XDG_STATE_HOME: join(home, "state"),
          XDG_DATA_HOME: join(home, "data"),
        }
      : {}),
    ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
    ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
  };
  if (windows)
    for (const folder of [env.APPDATA, env.LOCALAPPDATA, env.TEMP])
      await mkdir(folder, { recursive: true });
  const state = join(xdg ? env.XDG_STATE_HOME : env.LOCALAPPDATA, "code60");
  // Electron's own folder for the run, inside the home so it goes when the home does.
  const userData = join(home, "electron-user-data");
  const remove = () =>
    // A process that has just ended can hold a file for a moment on Windows. Cleanup retries, and
    // never replaces the test's own result with an error of its own.
    rm(home, { recursive: true, force: true, maxRetries: 10 }).catch((error) =>
      console.warn(`Could not remove the smoke-test home ${home}: ${error.message}`),
    );
  return { home, env, state, userData, remove };
}
