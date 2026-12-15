import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostPlatform } from "./host.js";
import { runShellCommand, SHELL_OUTPUT_BYTES } from "./shell-command.js";

const onWindows = hostPlatform().os === "win32";
/** Waits on a real process starting or stopping; Windows starts processes far more slowly. */
const PROCESS_WAIT_MS = onWindows ? 45_000 : 20_000;
/** A limit short enough to pass while a test waits, long enough for a shell to start. */
const SHORT_LIMIT_MS = 500;

/**
 * A private HOME and a PATH of only this Node.js and the system directories, so the commands
 * never find the developer's own tools or configuration.
 */
function privateEnvironment(home: string): NodeJS.ProcessEnv {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const system = onWindows ? [join(systemRoot, "System32"), systemRoot] : ["/usr/bin", "/bin"];
  const windows = onWindows
    ? Object.fromEntries(
        ["SystemRoot", "SystemDrive", "ComSpec", "PATHEXT"].flatMap((name) =>
          process.env[name] ? [[name, process.env[name]]] : [],
        ),
      )
    : {};
  return {
    ...windows,
    HOME: home,
    USERPROFILE: home,
    PATH: [dirname(process.execPath), ...system].join(delimiter),
  };
}

let home: string;
let cwd: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "code60-shell-command-")));
  env = privateEnvironment(home);
  cwd = await mkdtemp(join(home, "work-"));
  await writeFile(join(cwd, "fail.js"), "console.log('3 tests failed'); process.exit(3);\n");
  await writeFile(
    join(cwd, "hang.js"),
    "require('node:fs').writeFileSync('pid', String(process.pid)); setInterval(Object, 60_000);\n",
  );
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const run = (line: string, timeoutMs = PROCESS_WAIT_MS, signal?: AbortSignal) =>
  runShellCommand(line, { cwd, timeoutMs, env, ...(signal ? { signal } : {}) });

describe("runShellCommand", () => {
  it("runs a saved command line in its folder and reports its exit code, output and duration", async () => {
    const result = await run("node fail.js");
    expect(result).toMatchObject({ exitCode: 3, timedOut: false, cancelled: false });
    expect(result.output).toContain("3 tests failed");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect((await run("node -e 0")).exitCode).toBe(0);
  });

  it("counts a command that runs past its time limit as timed out and stops it", async () => {
    const result = await run("node hang.js", SHORT_LIMIT_MS);
    expect(result).toMatchObject({ exitCode: null, timedOut: true, cancelled: false });
    expect(result.durationMs).toBeGreaterThanOrEqual(SHORT_LIMIT_MS - 50);
  });

  it("stops the whole process tree when it is cancelled", async () => {
    const controller = new AbortController();
    const running = run("node hang.js", PROCESS_WAIT_MS, controller.signal);
    const pid = await vi.waitFor(
      async () => {
        const text = await readFile(join(cwd, "pid"), "utf8");
        expect(text).toMatch(/^\d+$/);
        return Number(text);
      },
      { timeout: PROCESS_WAIT_MS, interval: 20 },
    );
    controller.abort();
    expect(await running).toMatchObject({ exitCode: null, timedOut: false, cancelled: true });
    await vi.waitFor(() => expect(hostPlatform().processExists(pid)).toBe(false), {
      timeout: PROCESS_WAIT_MS,
      interval: 20,
    });
  });

  it("keeps only the redacted end of long output", async () => {
    const secret = ["sk", "proj", "a".repeat(24)].join("-");
    await writeFile(
      join(cwd, "noisy.js"),
      `for (let i = 0; i < 2000; i++) console.log('line ' + i); console.error('token=${secret}');\n`,
    );
    const result = await run("node noisy.js");
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("line 1999");
    expect(result.output).not.toContain("line 0\n");
    expect(result.output).not.toContain(secret);
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(2 * SHELL_OUTPUT_BYTES + 1);
  });

  it("reports a command line that cannot start instead of throwing", async () => {
    const refused = await runShellCommand("anything", {
      cwd,
      timeoutMs: SHORT_LIMIT_MS,
      host: {
        shellCommand: () => {
          throw new Error("refused line");
        },
      },
    });
    expect(refused).toMatchObject({ exitCode: null, timedOut: false, cancelled: false });
    expect(refused.output).toContain("refused line");
    const missing = await runShellCommand("node -e 0", {
      cwd: join(cwd, "missing"),
      timeoutMs: SHORT_LIMIT_MS,
      env,
    });
    expect(missing.exitCode).not.toBe(0);
    const aborted = new AbortController();
    aborted.abort();
    expect((await run("node -e 0", SHORT_LIMIT_MS, aborted.signal)).cancelled).toBe(true);
  });
});
