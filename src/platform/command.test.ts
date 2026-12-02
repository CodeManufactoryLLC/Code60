import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { mergeSearchPath, resolveCommand, spawnOwnedProcess } from "./index.js";
import { helperOwnedProcess } from "./process.js";

const fakeHelper = fileURLToPath(
  new URL("../../test/fixtures/fake-run-helper.mjs", import.meta.url),
);

afterEach(() => vi.unstubAllGlobals());
it("passes executable and arguments literally without a shell", async () => {
  const args = ["node", "a b", "$(touch unsafe)", "雪", "a; echo b"] as const;
  expect(await resolveCommand(args, process.env, "linux")).toEqual({
    file: "node",
    args: args.slice(1),
  });
});
it.each(["freebsd", "sunos"] as const)(
  "rejects %s before launching a process",
  async (platform) => {
    await expect(resolveCommand(["node"], {}, platform)).rejects.toThrow(
      "macOS, Linux and Windows only",
    );
    vi.stubGlobal("process", { ...process, platform });
    await expect(spawnOwnedProcess(["node"], process.cwd())).rejects.toThrow(
      "macOS, Linux and Windows only",
    );
  },
);
it("looks a bare Windows name up on the search path, and refuses one it cannot find", async () => {
  // Windows has an adapter, so commands resolve there; a name with nowhere to look is not found.
  await expect(resolveCommand(["node"], {}, "win32")).rejects.toThrow("could not find 'node'");
});

it("joins search paths by each system's own rules", () => {
  expect(mergeSearchPath(["/usr/bin", "relative", "/opt/bin", "/usr/bin"], posix)).toBe(
    "/usr/bin:/opt/bin",
  );
  expect(mergeSearchPath(["C:\\Tools", "relative", "D:\\bin", "C:\\Tools", "x\0y"], win32)).toBe(
    "C:\\Tools;D:\\bin",
  );
});

// Windows lookup rules on real files of whatever system runs this.
it("resolves Windows names by PATH and PATHEXT and runs npm shims' scripts on Node", async () => {
  const directory = await mkdtemp(join(tmpdir(), "code60-resolve-"));
  try {
    const script = join(directory, "node_modules", "tool", "cli.js");
    await mkdir(join(directory, "node_modules", "tool"), { recursive: true });
    await writeFile(script, "");
    await writeFile(
      join(directory, "tool.cmd"),
      '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*\r\n',
    );
    await writeFile(join(directory, "escape.cmd"), '"%_prog%"  "%dp0%\\..\\evil.js" %*\r\n');
    await writeFile(join(directory, "missing.cmd"), '"%_prog%"  "%dp0%\\gone.js" %*\r\n');
    await writeFile(join(directory, "plain.bat"), "@echo %*\r\n");
    // Node.js's own npm.cmd: it names its script beside itself, then runs it.
    const npmCli = join(directory, "node_modules", "npm", "bin", "npm-cli.js");
    await mkdir(dirname(npmCli), { recursive: true });
    await writeFile(npmCli, "");
    await writeFile(
      join(directory, "npm.cmd"),
      [
        ":: Created by npm, please don't edit manually.",
        "@ECHO OFF",
        'SET "NODE_EXE=%~dp0\\node.exe"',
        'SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"',
        '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
        "",
      ].join("\r\n"),
    );
    // The same layout naming anything but the bundled npm is refused.
    await writeFile(
      join(directory, "other.cmd"),
      'SET "NPM_CLI_JS=%~dp0\\evil.js"\r\n"%NODE_EXE%" "%NPM_CLI_JS%" %*\r\n',
    );
    // A real shim is a few hundred bytes; one past the bound is never read whole.
    await writeFile(
      join(directory, "huge.cmd"),
      `${"REM padding\r\n".repeat(2_000)}"%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*\r\n`,
    );
    await writeFile(join(directory, "agent.exe"), "");
    const env = { PATH: `relative;${directory}`, PATHEXT: ".exe;.cmd;.bat;bogus" };
    expect(await resolveCommand(["agent", "x"], env, "win32")).toEqual({
      file: join(directory, "agent.exe"),
      args: ["x"],
    });
    expect(await resolveCommand(["tool", "a b"], env, "win32")).toEqual({
      file: process.execPath,
      args: [script, "a b"],
    });
    // A path is used as given; a name with an extension is not given another one.
    expect(await resolveCommand([join(directory, "agent.exe")], {}, "win32")).toEqual({
      file: join(directory, "agent.exe"),
      args: [],
    });
    expect(await resolveCommand(["agent.exe"], env, "win32")).toMatchObject({ args: [] });
    expect(await resolveCommand(["npm", "ci"], env, "win32")).toEqual({
      file: process.execPath,
      args: [npmCli, "ci"],
    });
    for (const name of ["plain", "escape", "huge", "other"])
      await expect(resolveCommand([name], env, "win32"), name).rejects.toThrow("Refusing to run");
    await expect(resolveCommand(["missing"], env, "win32")).rejects.toThrow("missing script");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// The Windows launcher's own logic, with a stand-in for the helper so it runs on every system.
it("starts a program through the helper, passing its exit code and stopping it politely or by force", async () => {
  const helper = [process.execPath, fakeHelper] as const;
  const finished = await helperOwnedProcess(
    process.execPath,
    ["-e", "process.exitCode = 4"],
    process.cwd(),
    process.env,
    helper,
  );
  expect(await finished.exited).toMatchObject({ code: 4 });
  // A program that ends when its input closes stops politely.
  const polite = await helperOwnedProcess(
    process.execPath,
    ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"],
    process.cwd(),
    process.env,
    helper,
  );
  await polite.stop();
  expect(await polite.exited).toMatchObject({ code: 0 });
  expect(polite.hasExited()).toBe(true);
  // One that ignores it is stopped when the grace period is over.
  const stubborn = await helperOwnedProcess(
    process.execPath,
    ["-e", "setInterval(Boolean, 1e3)"],
    process.cwd(),
    process.env,
    helper,
  );
  expect(stubborn.hasExited()).toBe(false);
  await stubborn.stop(0);
  expect(stubborn.hasExited()).toBe(true);
  // A program that cannot be started is reported, not left half-made.
  await expect(
    helperOwnedProcess("x", [], process.cwd(), process.env, [
      join(tmpdir(), "code60-no-such-helper"),
    ]),
  ).rejects.toThrow("could not start 'x'");
});
