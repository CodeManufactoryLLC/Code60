// Packaged smoke test (KB-ARCH-010, layer L2): launches the built desktop package against an
// isolated home and checks that it runs its backend on the bundled Node.js, serves the interface,
// and stops the backend when asked to quit. On Windows it then takes the installer through the
// same journey: install, launch, quit, uninstall, with the user's data left in place. The
// package's debugger fuses are off, so this drives it as a user's system would: by process and by
// its loopback address.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const repository = fileURLToPath(new URL("..", import.meta.url));
const target = `${process.platform}-${process.arch}`;
const windows = process.platform === "win32";
const START_MS = 120_000;
const STOP_MS = 60_000;
// Installing or removing the package writes tens of thousands of small files, which took about
// six minutes on the x64 runner and more than ten on the arm64 one.
const INSTALL_MS = 1_500_000;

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
    if (windows && name.endsWith("-unpacked"))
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
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const until = async (description, check, budgetMs) => {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((done) => setTimeout(done, 200));
  }
};
const within = (promise, description, budgetMs) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), budgetMs);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

/** The command line the system reports for a process. */
async function commandLine(pid) {
  if (!windows) return (await execute("ps", ["-ww", "-o", "command=", "-p", String(pid)])).stdout;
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

/**
 * A private home for one run. With `xdg`, Code60's folders are named outright; without it they
 * fall where the operating system puts them, which on Windows is under the profile's application
 * data folders: the places an uninstall must leave alone.
 */
async function isolatedHome({ xdg }) {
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
  const remove = () =>
    // A process that has just ended can hold a file for a moment on Windows. Cleanup retries, and
    // never replaces the test's own result with an error of its own.
    rm(home, { recursive: true, force: true, maxRetries: 10 }).catch((error) =>
      console.warn(`Could not remove the smoke-test home ${home}: ${error.message}`),
    );
  return { home, env, state, remove };
}

/**
 * Launches the app, checks its backend and interface, and asks it to quit the way an installer or
 * a script does: a second launch with `--quit`, which the running app treats as its Quit action.
 */
async function launchAndQuit({ executable, resources, env, state }) {
  // Chromium's own sandbox needs a privileged helper that an unpacked CI build does not have.
  const args = process.platform === "linux" ? ["--no-sandbox"] : [];
  const app = spawn(executable, args, { env, stdio: ["ignore", "inherit", "inherit"] });
  const exited = new Promise((done) => app.once("exit", done));
  let backendPid;
  try {
    const connection = await until(
      "the packaged backend to start",
      async () => {
        if (app.exitCode !== null)
          throw new Error(`The desktop app exited early (${app.exitCode})`);
        try {
          return JSON.parse(await readFile(join(state, "gateway", "connection.json"), "utf8"));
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
    assert.ok(
      Number.isInteger(port) && port > 0 && port < 65536,
      "the backend listens on loopback",
    );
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

    // The quit request is itself a launch that ends at once; the running app then stops its
    // backend and exits. No signal and no forced end, on any operating system.
    const request = spawn(executable, [...args, "--quit"], { env, stdio: "ignore" });
    const [code] = await within(
      new Promise((done) => request.once("exit", (...result) => done(result))),
      "the quit request to return",
      STOP_MS,
    );
    assert.equal(code, 0, "the quit request ends cleanly");
    const [exitCode] = await within(
      exited.then((value) => [value]),
      "the app to quit",
      STOP_MS,
    );
    assert.equal(exitCode, 0, "the app exits cleanly after stopping its backend");
    await until("the backend to stop", () => !alive(backendPid), STOP_MS);
  } finally {
    if (app.exitCode === null && app.signalCode === null) app.kill("SIGKILL");
    if (backendPid && alive(backendPid)) process.kill(backendPid, "SIGKILL");
  }
}

/** The installer built for this target, if the package was built with one. */
async function installer(output) {
  const name = (await readdir(output)).find((entry) => /^Code60-.+\.exe$/.test(entry));
  return name ? join(output, name) : null;
}

/**
 * The Windows installer's journey: a silent per-user install, a launch of the installed app, a
 * quit, and a silent uninstall that removes the program and keeps the user's data.
 */
async function installJourney(setup) {
  const { home, env, state, remove } = await isolatedHome({ xdg: false });
  const directory = join(home, "Code60");
  const executable = join(directory, "Code60.exe");
  const uninstaller = join(directory, "Uninstall Code60.exe");
  try {
    // /S installs without a window; /D names the folder and must come last, unquoted.
    await execute(setup, ["/S", `/D=${directory}`], {
      env,
      timeout: INSTALL_MS,
      windowsVerbatimArguments: true,
    });
    assert.ok(await exists(executable), `the installer put the app in ${directory}`);
    assert.ok(await exists(uninstaller), "the installer wrote an uninstaller");
    await launchAndQuit({ executable, resources: join(directory, "resources"), env, state });
    assert.ok(await exists(join(state, "gateway")), "the installed app wrote its state");

    // `_?=` keeps the uninstaller in place instead of handing over to a copy, so it can be awaited.
    await execute(uninstaller, ["/S", `_?=${directory}`], {
      env,
      timeout: INSTALL_MS,
      windowsVerbatimArguments: true,
    });
    assert.ok(!(await exists(executable)), "uninstalling removes the app");
    assert.ok(!(await exists(join(directory, "resources"))), "uninstalling removes its resources");
    assert.ok(await exists(join(state, "gateway")), "uninstalling keeps the user's data");
  } finally {
    await remove();
  }
}

const output = resolve(
  process.argv.slice(2).find((argument) => !argument.startsWith("--")) ??
    join(repository, "release", "desktop", target),
);
const unpacked = await locate(output);
const run = await isolatedHome({ xdg: true });
try {
  await launchAndQuit({ ...unpacked, env: run.env, state: run.state });
} finally {
  await run.remove();
}
console.log(`Desktop package smoke test passed for ${target}.`);

// The install journey writes the per-user uninstall entry and Start menu shortcut for real, so it
// runs on a CI runner, or where it is asked for by name, and never by default on someone's machine.
const setup = windows ? await installer(output) : null;
if (setup && (process.env.CI || process.argv.includes("--install"))) {
  await installJourney(setup);
  console.log(`Desktop install journey passed for ${target}.`);
} else if (windows) {
  console.log(
    setup
      ? "Install journey skipped: pass --install to run it on this machine."
      : "Install journey skipped: no installer was built (--dir).",
  );
}
