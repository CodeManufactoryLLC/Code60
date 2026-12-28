// Smoke test of the desktop shell from a source checkout (no packaging): launches the real
// Electron shell against an isolated home, and checks that it supervises a backend, confines the
// window to it, keeps running when the window closes, and stops the backend on Quit.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";

const root = fileURLToPath(new URL("..", import.meta.url));
const START_MS = 90_000;
const home = await mkdtemp(join(tmpdir(), "code60-shell-smoke-"));
const env = {
  ...process.env,
  HOME: home,
  XDG_CONFIG_HOME: join(home, "config"),
  XDG_STATE_HOME: join(home, "state"),
  XDG_DATA_HOME: join(home, "data"),
  CODE60_SHELL_NODE: process.execPath,
};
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const application = await _electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [root, ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
  env,
  timeout: START_MS,
});
let backendPid;
try {
  const page = await application.firstWindow({ timeout: START_MS });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: START_MS });
  const origin = new URL(page.url()).origin;

  const connection = JSON.parse(
    await readFile(join(env.XDG_STATE_HOME, "code60", "gateway", "connection.json"), "utf8"),
  );
  backendPid = connection.pid;
  assert.equal(connection.origin, origin, "the window loads the supervised backend");
  assert.ok(alive(backendPid), "the backend process is running");
  assert.notEqual(backendPid, application.process().pid, "the backend is not the Electron process");

  // The page has no Node.js or Electron access.
  assert.deepEqual(
    await page.evaluate(() => [typeof require, typeof process, typeof window.electron]),
    ["undefined", "undefined", "undefined"],
  );

  // An HTML preview's own origin loads in a frame. No preview is open here, so it says so.
  const preview = new URL("/index.html", origin);
  preview.hostname = `${"0".repeat(32)}.localhost`;
  await page.evaluate((address) => {
    const frame = document.createElement("iframe");
    frame.src = address;
    document.body.append(frame);
  }, preview.href);
  const framed = await until(
    "the preview frame",
    () => page.frames().find((frame) => frame.url().includes(".localhost:")),
    10_000,
  );
  await framed.getByText("This preview has ended.").waitFor({ timeout: 10_000 });

  // Navigation away from the backend is refused and no second window opens.
  await page.evaluate(() => {
    window.location.href = "https://example.invalid/";
  });
  await page.evaluate(() => window.open("https://example.invalid/", "_blank"));
  await page.waitForTimeout(500);
  assert.equal(new URL(page.url()).origin, origin, "the window stayed on the backend");
  assert.equal(application.windows().length, 1, "no second window opened");

  // Closing the window hides it; the app and its backend keep running.
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await until(
    "the window to hide",
    () =>
      application.evaluate(({ BrowserWindow }) => {
        const [window] = BrowserWindow.getAllWindows();
        return Boolean(window) && !window.isVisible();
      }),
    10_000,
  );
  assert.ok(alive(backendPid), "the backend survives a closed window");

  // Quit stops the backend together with the shell.
  const exited = new Promise((resolve) => application.process().once("exit", resolve));
  await application.evaluate(({ app }) => app.quit()).catch(() => {});
  await exited;
  await until("the backend to stop", () => !alive(backendPid), 30_000);
  console.log("Desktop shell smoke test passed.");
} finally {
  await application.close().catch(() => {});
  if (backendPid && alive(backendPid)) process.kill(backendPid, "SIGKILL");
  await rm(home, { recursive: true, force: true });
}
