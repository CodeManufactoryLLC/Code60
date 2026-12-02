import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runContainerDevelopment } from "../scripts/devcontainer-forward.mjs";

const cleanup = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function session(source) {
  const directory = await mkdtemp(join(tmpdir(), "code60-session-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "scripts"));
  await writeFile(join(directory, "scripts/dev.mjs"), source);
  const children = [];
  const launch = (_file, args, options) => {
    expect(args.slice(0, 4)).toEqual(["exec", "-i", "owned-container", "node"]);
    // Terminal Ctrl+C must not reach the session client directly (see runContainerDevelopment).
    if (process.platform !== "win32") expect(options.detached).toBe(true);
    const child = spawn(process.execPath, [args[4]], {
      ...options,
      cwd: directory,
      stdio: ["pipe", "pipe", "ignore"],
    });
    children.push(child);
    return child;
  };
  const abort = new AbortController();
  // Hermetic: a token in the developer's own shell must not change the command under test.
  const { CODE60_GITHUB_TOKEN: _ambient, ...env } = process.env;
  const done = runContainerDevelopment(resolve("."), "owned-container", {
    signal: abort.signal,
    spawn: launch,
    env,
  });
  void done.catch(() => {});
  cleanup.push(async () => {
    abort.abort();
    await done.catch(() => {});
  });
  return { directory, done, abort, children };
}

// These two run the real session script, which only ever runs inside the Linux container: it
// listens on a Unix socket and signals a process group.
const posixOnly = it.runIf(process.platform !== "win32");

posixOnly("waits for remote graceful shutdown before completing host cancellation", async () => {
  const dev = await session(`import {writeFileSync} from 'node:fs';
    process.on('SIGTERM', () => {writeFileSync('stopped','graceful'); clearInterval(keep);});
    const keep=setInterval(()=>{},1000); writeFileSync('ready','yes');`);
  await vi.waitFor(async () =>
    expect(await readFile(join(dev.directory, "ready"), "utf8")).toBe("yes"),
  );
  dev.abort.abort();
  await expect(dev.done).rejects.toMatchObject({ name: "AbortError" });
  expect(await readFile(join(dev.directory, "stopped"), "utf8")).toBe("graceful");
  expect(dev.children[0].exitCode).toBe(0);
});

posixOnly("reports remote development failure without leaving stdin open", async () => {
  const dev = await session("process.exitCode=7;");
  await expect(dev.done).rejects.toThrow("Container development failed (7)");
  expect(dev.children[0].exitCode).toBe(7);
});

it("forwards an operator GitHub token to the container by name only, and nothing when unset", async () => {
  const token = ["github", "pat", "devcontainer", "fixture"].join("-");
  // The checkout is mounted at its host path, so this is a host path: unchanged on POSIX.
  const sessionScript = join("/checkout", "scripts/devcontainer-session.mjs");
  const run = async (env) => {
    const calls = [];
    const abort = new AbortController();
    const launch = (file, args, options) => {
      calls.push({ file, args, options });
      abort.abort();
      return spawn(process.execPath, ["-e", ""], { stdio: ["pipe", "pipe", "ignore"] });
    };
    await runContainerDevelopment("/checkout", "owned-container", {
      signal: abort.signal,
      spawn: launch,
      env,
    }).catch(() => {});
    expect(calls).toHaveLength(1);
    return calls[0];
  };
  const forwarded = await run({ PATH: process.env.PATH, CODE60_GITHUB_TOKEN: token });
  expect(forwarded.args).toEqual([
    "exec",
    "-i",
    "-e",
    "CODE60_GITHUB_TOKEN",
    "owned-container",
    "node",
    sessionScript,
  ]);
  // Docker reads the value from its own environment; it is never an argument.
  expect(forwarded.args.join(" ")).not.toContain(token);
  expect(forwarded.options.env.CODE60_GITHUB_TOKEN).toBe(token);
  for (const env of [
    { PATH: process.env.PATH },
    { PATH: process.env.PATH, CODE60_GITHUB_TOKEN: "  " },
  ])
    expect((await run(env)).args).toEqual(["exec", "-i", "owned-container", "node", sessionScript]);
});

it("rejects pre-cancelled development without spawning a process", async () => {
  const abort = new AbortController();
  abort.abort();
  const launch = vi.fn();
  await expect(
    runContainerDevelopment("/unused", "unused", { signal: abort.signal, spawn: launch }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(launch).not.toHaveBeenCalled();
});
