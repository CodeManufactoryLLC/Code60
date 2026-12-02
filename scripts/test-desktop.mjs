// Packaged smoke test (KB-ARCH-010, layer L2): launches the built desktop package against an
// isolated home and checks that it runs its backend on the bundled Node.js, serves the interface,
// and stops the backend when asked to quit. The package's debugger fuses are off, so this drives
// it as a user's system would: by process and by its loopback address.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("..", import.meta.url));
const target = `${process.platform}-${process.arch}`;
const START_MS = 120_000;
const STOP_MS = 60_000;

/** The executable and resources directory of the unpacked package for this target. */
async function locate(output) {
  for (const name of await readdir(output)) {
    if (process.platform === "darwin" && name.startsWith("mac")) {
      const contents = join(output, name, "Code60.app", "Contents");
      return {
        executable: join(contents, "MacOS", "Code60"),
        resources: join(contents, "Resources"),
      };
    }
    if (process.platform === "linux" && name.endsWith("-unpacked"))
      return {
        executable: join(output, name, "code60"),
        resources: join(output, name, "resources"),
      };
    if (process.platform === "win32" && name.endsWith("-unpacked"))
      return {
        executable: join(output, name, "Code60.exe"),
        resources: join(output, name, "resources"),
      };
  }
  throw new Error(`No unpacked desktop package in ${output}; run npm run package:desktop -- --dir`);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const until = async (description, check, budgetMs) => {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((done) => setTimeout(done, 200));
  }
};

/** The command line the system reports for a process. */
async function commandLine(pid) {
  if (process.platform !== "win32")
    return (await execute("ps", ["-ww", "-o", "command=", "-p", String(pid)])).stdout;
  const { stdout } = await execute(
    join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`,
    ],
    { windowsHide: true },
  );
  return stdout;
}

const output = resolve(process.argv[2] ?? join(repository, "release", "desktop", target));
const { executable, resources } = await locate(output);
const home = await mkdtemp(join(tmpdir(), "code60-desktop-smoke-"));
// A minimal system search path, and on Windows the profile folders a process expects.
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const env = {
  ...(process.platform === "win32"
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
  XDG_CONFIG_HOME: join(home, "config"),
  XDG_STATE_HOME: join(home, "state"),
  XDG_DATA_HOME: join(home, "data"),
  ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
  ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
};
if (process.platform === "win32")
  for (const folder of [env.APPDATA, env.LOCALAPPDATA, env.TEMP])
    await mkdir(folder, { recursive: true });
// Chromium's own sandbox needs a privileged helper that an unpacked CI build does not have.
const args = process.platform === "linux" ? ["--no-sandbox"] : [];
const app = spawn(executable, args, { env, stdio: ["ignore", "inherit", "inherit"] });
const exited = new Promise((done) => app.once("exit", done));
let backendPid;
try {
  const connection = await until(
    "the packaged backend to start",
    async () => {
      if (app.exitCode !== null) throw new Error(`The desktop app exited early (${app.exitCode})`);
      try {
        return JSON.parse(
          await readFile(join(env.XDG_STATE_HOME, "code60", "gateway", "connection.json"), "utf8"),
        );
      } catch {
        return null;
      }
    },
    START_MS,
  );
  backendPid = connection.pid;
  // Requests go only to a loopback address rebuilt from the validated port number, never to an
  // address taken as text from the connection record.
  const port = Number(/^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(connection.origin)?.[1]);
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536, "the backend listens on loopback");
  const origin = `http://127.0.0.1:${port}`;
  assert.notEqual(backendPid, app.pid, "the backend is a separate process");

  // The backend runs on the Node.js shipped inside the package, never on Electron or a system Node.
  const stdout = await commandLine(backendPid);
  assert.ok(
    stdout.includes(join(resources, "node", "bin", "node")),
    `the backend runs on the bundled Node.js: ${stdout.trim()}`,
  );
  assert.ok(stdout.includes(join(resources, "backend", "dist", "gateway", "main.js")));

  // The interface and its API answer on the loopback address.
  const page = await until(
    "the interface to be served",
    async () => {
      const response = await fetch(`${origin}/`).catch(() => null);
      return response?.ok ? response.text() : null;
    },
    START_MS,
  );
  assert.match(page, /<div id="root"|<title>/i);
  const api = await fetch(`${origin}/api/connection`);
  assert.equal(api.status, 200, "the backend API answers");

  // A stop request quits the app, and the backend stops with it. Windows has no polite signal for a
  // windowed program, so there the app is ended outright and its helper's Job Object, which
  // follows the app's process, ends the backend.
  app.kill("SIGTERM");
  await Promise.race([
    exited,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("The app did not quit")), STOP_MS),
    ),
  ]);
  await until("the backend to stop", () => !alive(backendPid), STOP_MS);
  console.log(`Desktop package smoke test passed for ${target}.`);
} finally {
  if (app.exitCode === null && app.signalCode === null) app.kill("SIGKILL");
  if (backendPid && alive(backendPid)) process.kill(backendPid, "SIGKILL");
  // A process that has just ended can hold a file for a moment on Windows. Cleanup retries, and
  // never replaces the test's own result with an error of its own.
  await rm(home, { recursive: true, force: true, maxRetries: 10 }).catch((error) =>
    console.warn(`Could not remove the smoke-test home ${home}: ${error.message}`),
  );
}
