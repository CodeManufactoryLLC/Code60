import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type OwnedProcess, spawnOwnedProcess } from "./index.js";
import { watchOwner } from "./process.js";

const children: OwnedProcess[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(children.splice(0).map((child) => child.stop(0)));
  // A stopped program is gone, on Windows too: its directory is free to remove at once.
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function directory() {
  const dir = await mkdtemp(join(tmpdir(), "code60-native-"));
  directories.push(dir);
  return dir;
}
async function launch(script: string, ...args: string[]) {
  const child = await spawnOwnedProcess(
    [process.execPath, "-e", script, ...args],
    await directory(),
  );
  children.push(child);
  return child;
}

describe("owned native processes", () => {
  it("makes repeated and concurrent stops idempotent", async () => {
    const child = await launch("setInterval(() => {}, 1000)");
    const started = Date.now();
    await Promise.all([child.stop(1000), child.stop(0), child.stop(0)]);
    await child.stop(0);
    expect(Date.now() - started).toBeLessThan(7_000);
  });

  it("reports the root exit code without waiting for stop", async () => {
    const child = await launch("setTimeout(() => process.exit(3), 100)");
    expect(await child.exited).toEqual({ code: 3, signal: null });
  });

  it("round trips executable arguments without shell interpretation", async () => {
    const args = [
      "",
      "space here",
      "雪",
      '"quoted"',
      "trailing\\",
      "%PATH%",
      "!",
      "&",
      "|",
      "^",
      "(x)",
      "<",
      ">",
    ];
    const child = await launch(
      "process.stdout.write(JSON.stringify(process.argv.slice(1)))",
      ...args,
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    expect((await child.exited).code).toBe(0);
    await child.stop(0);
    expect(JSON.parse(output)).toEqual(args);
  });

  it("kills descendants when the root exits, without touching an unrelated sentinel", async () => {
    const dir = await directory();
    const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    try {
      const pidFile = join(dir, "child.pid");
      const child = await launch(
        `
        const {spawn}=require('node:child_process');
        const {writeFileSync}=require('node:fs');
        const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
        writeFileSync(process.argv[1],String(child.pid));
        setTimeout(()=>process.exit(0),100);
      `,
        pidFile,
      );
      await child.exited;
      await child.stop(0);
      const pid = Number(await readFile(pidFile, "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
      expect(() => process.kill(sentinel.pid as number, 0)).not.toThrow();
    } finally {
      sentinel.kill();
    }
  });
  // Signals the negated POSIX process group identifier; Windows has no process groups, and its
  // helper's Job Object ends the tree, as the descendant test above shows on every system.
  it.runIf(process.platform !== "win32")(
    "retries verification after a delayed group exit without re-signalling an old identifier",
    async () => {
      const child = await launch("process.exit(0)");
      await child.exited;
      const original = process.kill.bind(process);
      let groupPresent = true;
      const signals: (number | string | undefined)[] = [];
      const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
        if (pid === -child.pid) {
          if (signal === 0 && groupPresent) return true;
          if (signal !== 0) signals.push(signal);
        }
        return original(pid, signal);
      });
      vi.useFakeTimers();
      try {
        const failed = expect(child.stop(0)).rejects.toThrow("cleanup exceeded");
        await vi.advanceTimersByTimeAsync(7_100);
        await failed;
        const previous = [...signals];
        groupPresent = false;
        await child.stop(0);
        expect(signals).toEqual(previous);
      } finally {
        kill.mockRestore();
        vi.useRealTimers();
      }
    },
  );
});

/** Whether any process of a POSIX process group this test started is still alive. */
function groupAlive(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Stops what is left of a group this test started, if anything is. */
function endGroup(group: number | undefined): void {
  if (group === undefined || !groupAlive(group)) return;
  process.kill(-group, "SIGKILL");
}

/** Whether an owner watcher for `group` is still running. */
function watcherRunning(group: number): boolean {
  const table = execFileSync("ps", ["-A", "-ww", "-o", "command="], { encoding: "utf8" });
  return table.split("\n").some((line) => line.trim().endsWith(`code60-owner-watch ${group}`));
}

/**
 * Waits on a real process starting or stopping: PROCESS_CONDITION_WAIT_MS in
 * test/support/budgets.ts, which a test in `src` may not import.
 */
const PROCESS_WAIT_MS = process.platform === "win32" ? 45_000 : 20_000;
const poll = { timeout: PROCESS_WAIT_MS, interval: 50 };

// Windows needs no watcher: the helper's Job Object ends the tree once its owner is gone.
describe.runIf(process.platform !== "win32")("owned processes that end with their owner", () => {
  it(
    "ends the agent's whole group when its owner crashes without stopping it (#682)",
    async () => {
      const dir = await directory();
      const fixture = join(dir, "owner.mts");
      const module = pathToFileURL(fileURLToPath(new URL("./process.ts", import.meta.url))).href;
      // A stand-in backend: it starts an agent that starts a helper of its own, reports the
      // agent's group, and waits to be killed without a chance to clean up.
      await writeFile(
        fixture,
        `
        import { spawnOwnedProcess } from ${JSON.stringify(module)};
        const agent = await spawnOwnedProcess(
          [process.execPath, "-e", ${JSON.stringify(
            "require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(Boolean, 1e3)'], { stdio: 'ignore' }); setInterval(Boolean, 1e3);",
          )}],
          ${JSON.stringify(dir)},
          process.env,
          { endWithOwner: true },
        );
        process.stdout.write(String(agent.pid) + "\\n");
        setInterval(Boolean, 1e3);
        `,
      );
      const owner = spawn(process.execPath, ["--import", "tsx", fixture], {
        cwd: process.cwd(),
        stdio: ["ignore", "pipe", "inherit"],
      });
      let group: number | undefined;
      try {
        let output = "";
        owner.stdout.on("data", (chunk) => {
          output += chunk.toString();
        });
        group = await vi.waitFor(() => {
          const pid = Number.parseInt(output, 10);
          if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("no agent yet");
          return pid;
        }, poll);
        const agentGroup = group;
        expect(groupAlive(agentGroup)).toBe(true);
        await vi.waitFor(() => expect(watcherRunning(agentGroup)).toBe(true), poll);
        owner.kill("SIGKILL");
        await expect.poll(() => groupAlive(agentGroup), poll).toBe(false);
        await expect.poll(() => watcherRunning(agentGroup), poll).toBe(false);
      } finally {
        owner.kill("SIGKILL");
        endGroup(group);
      }
    },
    3 * PROCESS_WAIT_MS,
  );

  it(
    "lets the watcher go once the agent's group is gone, without signalling anything",
    async () => {
      const child = await spawnOwnedProcess(
        [process.execPath, "-e", "process.exit(0)"],
        await directory(),
        process.env,
        { endWithOwner: true },
      );
      children.push(child);
      await child.exited;
      await expect.poll(() => watcherRunning(child.pid), poll).toBe(false);

      const stopped = await spawnOwnedProcess(
        [process.execPath, "-e", "setInterval(Boolean, 1e3)"],
        await directory(),
        process.env,
        { endWithOwner: true },
      );
      children.push(stopped);
      await vi.waitFor(() => expect(watcherRunning(stopped.pid)).toBe(true), poll);
      await stopped.stop(0);
      await expect.poll(() => watcherRunning(stopped.pid), poll).toBe(false);
    },
    3 * PROCESS_WAIT_MS,
  );

  it("never signals a group once released", async () => {
    const sleeper = spawn(process.execPath, ["-e", "setInterval(Boolean, 1e3)"], {
      detached: true,
      stdio: "ignore",
    });
    const group = sleeper.pid as number;
    try {
      const watch = watchOwner(group);
      expect(watch.pid).toBeDefined();
      watch.release();
      await expect.poll(() => watcherRunning(group), poll).toBe(false);
      expect(groupAlive(group)).toBe(true);
    } finally {
      endGroup(group);
    }
  });
});
