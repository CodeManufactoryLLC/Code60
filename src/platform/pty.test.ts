import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostPlatformFor } from "./host.js";
import { clampDimensions, resolveUserShell, spawnOwnedPty, writeWithBackpressure } from "./pty.js";

const onWindows = process.platform === "win32";
/** How long a Windows terminal case may take: starting PowerShell on a ConPTY is slow. */
const WINDOWS_TERMINAL_BUDGET_MS = 40_000;
/**
 * The cases below that drive `/bin/sh` (scripts, job control, SIGHUP) are POSIX-only: on Windows
 * the terminal runs PowerShell on a ConPTY, and the Windows cases here say the same in its words.
 */
const posixOnly = it.runIf(!onWindows);
/** On Windows the account names no shell, so the terminal uses PowerShell, as Code60 does. */
const windowsEnv = (extra: NodeJS.ProcessEnv = {}) => {
  const { SHELL: _shell, ...rest } = process.env;
  return { ...rest, ...extra };
};

describe("platform PTY", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it("clamps terminal dimensions to safe bounds", () => {
    expect(clampDimensions(0, 0)).toEqual({ cols: 2, rows: 1 });
    expect(clampDimensions(9999, 9999)).toEqual({ cols: 500, rows: 200 });
    expect(clampDimensions(80.9, 24.4)).toEqual({ cols: 80, rows: 24 });
    expect(clampDimensions(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ cols: 80, rows: 24 });
  });

  it("holds input until a full stream drains, and settles when it closes (#685)", async () => {
    const held: Array<() => void> = [];
    const stream = new Writable({
      highWaterMark: 4,
      write(_chunk, _encoding, callback) {
        held.push(() => callback());
      },
    });
    await expect(writeWithBackpressure(stream, "ab")).resolves.toBeUndefined();
    let taken = false;
    const full = writeWithBackpressure(stream, "cdef").then(() => {
      taken = true;
    });
    await Promise.resolve();
    expect(taken).toBe(false);
    for (const release of held.splice(0)) release();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    for (const release of held.splice(0)) release();
    await full;
    expect(stream.listenerCount("drain")).toBe(0);
    const closing = writeWithBackpressure(stream, "ghijkl");
    stream.destroy();
    await closing;
    expect(stream.listenerCount("close")).toBe(0);
    await expect(writeWithBackpressure(stream, "after")).resolves.toBeUndefined();
  });

  it("settles held input when the PTY ends with its stdin still open (#685)", async () => {
    const stream = new Writable({ highWaterMark: 1, write() {} });
    const ended = new AbortController();
    let settled = false;
    const holding = writeWithBackpressure(stream, "paste", ended.signal).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    ended.abort();
    await holding;
    expect(stream.destroyed).toBe(false);
    expect(stream.listenerCount("drain")).toBe(0);
    expect(stream.listenerCount("close")).toBe(0);
    await expect(writeWithBackpressure(stream, "after", ended.signal)).resolves.toBeUndefined();
  });

  it("resolves macOS and Linux shells cleanly", () => {
    const mac = resolveUserShell({ SHELL: "/bin/zsh" }, hostPlatformFor("darwin"), {
      isExecutable: (path) => path === "/bin/zsh",
    });
    expect(mac).toEqual({ file: "/bin/zsh", args: ["-l"], name: "zsh" });

    const linux = resolveUserShell({ SHELL: "/nonexistent" }, hostPlatformFor("linux"), {
      accountShell: () => "/bin/bash",
      isExecutable: (path) => path === "/bin/bash",
    });
    expect(linux).toEqual({ file: "/bin/bash", args: [], name: "bash" });

    expect(() =>
      resolveUserShell({ SHELL: "/missing" }, hostPlatformFor("linux"), {
        accountShell: () => null,
        isExecutable: () => false,
      }),
    ).toThrow("No executable shell found");
  });

  posixOnly(
    "spawns a real POSIX PTY in cwd, handles input/resize/exit, and cleans up on stop",
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-pty-test-")));
      dirs.push(dir);
      const pty = await spawnOwnedPty({
        cwd: dir,
        cols: 80,
        rows: 24,
        env: { ...process.env, SHELL: "/bin/sh", PS1: "$ " },
      });
      try {
        expect(pty.pid).toBeGreaterThan(0);
        expect(pty.shell).toBe("sh");
        expect(pty.hasExited()).toBe(false);

        let output = "";
        const off = pty.onData((chunk) => {
          output += chunk;
        });

        pty.resize(100, 30);
        pty.write("pwd\n");
        pty.write("echo CODE60_PTY_OK\n");
        pty.write("exit 0\n");

        const result = await pty.exited;
        off();
        expect(result.code).toBe(0);
        expect(pty.hasExited()).toBe(true);
        expect(output).toContain(dir);
        expect(output).toContain("CODE60_PTY_OK");
      } finally {
        await pty.stop();
      }
    },
  );

  posixOnly(
    "delivers all trailing output before reporting the exit",
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-pty-tail-")));
      dirs.push(dir);
      const pty = await spawnOwnedPty({
        cwd: dir,
        cols: 80,
        rows: 24,
        env: { ...process.env, SHELL: "/bin/sh", PS1: "$ " },
      });
      try {
        let output = "";
        let outputAtExit = "";
        pty.onData((chunk) => {
          output += chunk;
        });
        void pty.exited.then(() => {
          outputAtExit = output;
        });
        // About 120 KiB written in the shell's final moments, ending with a marker.
        pty.write(
          "i=0; while [ $i -lt 1500 ]; do echo 0123456789012345678901234567890123456789012345678901234567890123456789012345678; i=$((i+1)); done; echo CODE60_TAIL_END; exit 0\n",
        );
        const result = await pty.exited;
        expect(result.code).toBe(0);
        await Promise.resolve();
        expect(outputAtExit).toContain("CODE60_TAIL_END");
      } finally {
        await pty.stop();
      }
    },
    20_000,
  );

  posixOnly(
    "reports how the shell ended when stopped and stops a foreground job that ignores SIGHUP",
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-pty-stop-")));
      dirs.push(dir);
      const marker = join(dir, "job.pid");
      const pty = await spawnOwnedPty({
        cwd: dir,
        cols: 80,
        rows: 24,
        env: { ...process.env, SHELL: "/bin/sh", PS1: "$ " },
      });
      let jobPid = 0;
      try {
        // Job control puts the foreground job in its own process group; it ignores HUP and TERM.
        pty.write(
          `set -m; sh -c 'trap "" HUP TERM; echo $$ > ${marker}; while :; do sleep 1; done'\n`,
        );
        const { readFile } = await import("node:fs/promises");
        await expect
          .poll(async () => (await readFile(marker, "utf8").catch(() => "")).trim(), {
            timeout: 5_000,
          })
          .not.toBe("");
        jobPid = Number((await readFile(marker, "utf8")).trim());
        expect(() => process.kill(jobPid, 0)).not.toThrow();
        await pty.stop();
        const result = await pty.exited;
        // The exit frame still arrives after stop, so the signal is reported, not a bare null.
        expect(result.signal ?? result.code).not.toBeNull();
        await expect
          .poll(
            () => {
              try {
                process.kill(jobPid, 0);
                return true;
              } catch {
                return false;
              }
            },
            { timeout: 5_000 },
          )
          .toBe(false);
      } finally {
        await pty.stop();
        if (jobPid)
          try {
            process.kill(jobPid, "SIGKILL");
          } catch {}
      }
    },
    20_000,
  );

  posixOnly(
    "clears /dev/null GIT_CONFIG_GLOBAL and disabled GIT_TERMINAL_PROMPT in interactive shells",
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-pty-env-")));
      dirs.push(dir);
      const pty = await spawnOwnedPty({
        cwd: dir,
        cols: 80,
        rows: 24,
        env: {
          ...process.env,
          SHELL: "/bin/sh",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_TERMINAL_PROMPT: "0",
        },
      });
      try {
        let output = "";
        const off = pty.onData((chunk) => {
          output += chunk;
        });
        pty.write('printf "CFG=[%s] PROMPT=[%s]\\n" "$GIT_CONFIG_GLOBAL" "$GIT_TERMINAL_PROMPT"\n');
        pty.write("exit 0\n");
        const result = await pty.exited;
        off();
        expect(result.code).toBe(0);
        expect(output).toContain("CFG=[] PROMPT=[]");
      } finally {
        await pty.stop();
      }
    },
  );

  it.runIf(onWindows)(
    "runs PowerShell on a ConPTY in cwd, handles input/resize/exit",
    { timeout: WINDOWS_TERMINAL_BUDGET_MS },
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-pty-test-")));
      dirs.push(dir);
      const pty = await spawnOwnedPty({ cwd: dir, cols: 120, rows: 30, env: windowsEnv() });
      try {
        expect(pty.pid).toBeGreaterThan(0);
        expect(pty.shell).toBe("powershell.exe");
        expect(pty.hasExited()).toBe(false);
        let output = "";
        const off = pty.onData((chunk) => {
          output += chunk;
        });
        pty.resize(140, 40);
        // The answers appear only if the shell ran the commands; the typed text does not hold them.
        pty.write("Write-Output ('cwd=' + (Get-Location).Path)\r");
        pty.write("Write-Output ('CODE60_' + 'PTY_OK')\r");
        pty.write("exit 0\r");
        const result = await pty.exited;
        off();
        expect(result.code).toBe(0);
        expect(pty.hasExited()).toBe(true);
        expect(output).toContain(`cwd=${dir}`);
        expect(output).toContain("CODE60_PTY_OK");
      } finally {
        await pty.stop();
      }
    },
  );

  it.runIf(onWindows)(
    "clears a NUL GIT_CONFIG_GLOBAL and disabled GIT_TERMINAL_PROMPT in PowerShell",
    { timeout: WINDOWS_TERMINAL_BUDGET_MS },
    async () => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-pty-env-")));
      dirs.push(dir);
      const pty = await spawnOwnedPty({
        cwd: dir,
        cols: 120,
        rows: 30,
        env: windowsEnv({ GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" }),
      });
      try {
        let output = "";
        const off = pty.onData((chunk) => {
          output += chunk;
        });
        pty.write(
          "Write-Output ('CFG=[' + $env:GIT_CONFIG_GLOBAL + '] PROMPT=[' + $env:GIT_TERMINAL_PROMPT + ']')\r",
        );
        pty.write("exit 0\r");
        const result = await pty.exited;
        off();
        expect(result.code).toBe(0);
        expect(output).toContain("CFG=[] PROMPT=[]");
      } finally {
        await pty.stop();
      }
    },
  );

  it("stops an idle POSIX PTY cleanly", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "code60-pty-stop-")));
    dirs.push(dir);
    const pty = await spawnOwnedPty({
      cwd: dir,
      cols: 80,
      rows: 24,
      env: { ...process.env, SHELL: "/bin/sh" },
    });
    expect(pty.hasExited()).toBe(false);
    await pty.stop();
    expect(pty.hasExited()).toBe(true);
    expect(() => process.kill(pty.pid, 0)).toThrow();
  });
});
