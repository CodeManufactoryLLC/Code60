import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostPlatform } from "./host.js";
import { runShellCommand } from "./shell-command.js";

const posix = hostPlatform().os !== "win32";

describe.runIf(posix)("runShellCommand", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "code60-shell-command-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns the exit code and what the command printed on both streams", async () => {
    const result = await runShellCommand("echo out; echo err >&2; exit 3", {
      cwd: dir,
      timeoutMs: 30_000,
    });
    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
    expect(result.output).toContain("out");
    expect(result.output).toContain("err");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("runs the command line in the given directory, through a shell", async () => {
    const result = await runShellCommand("pwd && echo 'a b' | wc -w", {
      cwd: dir,
      timeoutMs: 30_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(dir.split("/").at(-1));
    expect(result.output).toMatch(/\b2\b/);
  });

  it("keeps only the end of a long output", async () => {
    const result = await runShellCommand("printf 'aaaaaaaaaa'; printf 'tail'", {
      cwd: dir,
      timeoutMs: 30_000,
      outputLimit: 6,
    });
    expect(result.output).toBe("aatail");
  });

  it("stops a command that runs past its time limit, with everything it started", async () => {
    const result = await runShellCommand("sleep 600 & echo started; wait", {
      cwd: dir,
      timeoutMs: 200,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.output).toContain("started");
  });

  it("stops the command when its signal aborts", async () => {
    const controller = new AbortController();
    const running = runShellCommand("echo started; sleep 600", {
      cwd: dir,
      timeoutMs: 600_000,
      signal: controller.signal,
    });
    controller.abort();
    const result = await running;
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).not.toBe(0);
  });

  it("gives the command no input", async () => {
    const result = await runShellCommand("cat; echo done", { cwd: dir, timeoutMs: 30_000 });
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe("done\n");
  });
});
