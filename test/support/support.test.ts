import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROCESS_CONDITION_WAIT_MS, UNIT_CONDITION_WAIT_MS } from "./budgets.js";
import {
  createHermeticEnvironment,
  findHostTool,
  type HermeticEnvironment,
  hermeticSystemDirectories,
} from "./hermetic-env.js";
import { waitForCondition } from "./poll.js";
import { childProcesses, expectNoLeakedChildren, leakedChildren } from "./process-leaks.js";
import { syntheticSecret } from "./synthetic-secrets.js";

const onWindows = process.platform === "win32";
// POSIX names its system directories here; Windows has them wherever the system is installed.
const systemDirectories = onWindows ? hermeticSystemDirectories() : ["/usr/bin", "/bin"];

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("hermetic environment", () => {
  async function create(options?: Parameters<typeof createHermeticEnvironment>[0]) {
    const hermetic: HermeticEnvironment = await createHermeticEnvironment(options);
    cleanups.push(hermetic.cleanup);
    return hermetic;
  }

  it("gives a private home, XDG directories and a PATH without the developer's directories", async () => {
    const { home, env } = await create();
    expect(env.HOME).toBe(home);
    for (const name of [
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "XDG_CACHE_HOME",
      "TMPDIR",
    ])
      expect(env[name]?.startsWith(`${home}${sep}`)).toBe(true);
    const entries = env.PATH?.split(delimiter) ?? [];
    expect(entries.slice(-2)).toEqual(systemDirectories);
    for (const entry of (process.env.PATH ?? "").split(delimiter))
      if (!systemDirectories.includes(entry)) expect(entries).not.toContain(entry);
  });

  it("links only the requested tools and removes everything on cleanup", async () => {
    const hermetic = await createHermeticEnvironment({ tools: ["node"] });
    const toolBin = hermetic.env.PATH?.split(delimiter)[1] ?? "";
    if (onWindows) {
      // A Windows program keeps its extension, and is a hard link where the account may not
      // create symbolic links: the same file, without resolving to the same path.
      const linked = await stat(join(toolBin, "node.exe"), { bigint: true });
      expect(linked.ino).toBe((await stat(process.execPath, { bigint: true })).ino);
      await expect(readFile(join(toolBin, "npm.cmd"))).rejects.toThrow();
    } else expect(await realpath(join(toolBin, "node"))).toBe(await realpath(process.execPath));
    await expect(readFile(join(toolBin, "npm"))).rejects.toThrow();
    await hermetic.cleanup();
    await expect(realpath(hermetic.home)).rejects.toThrow();
  });

  it("fails fast with a clear message for a tool the host lacks", async () => {
    await expect(createHermeticEnvironment({ tools: ["code60-no-such-tool"] })).rejects.toThrow(
      'needs "code60-no-such-tool" on PATH',
    );
  });

  it("skips directories and non-executable files that shadow a usable command", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "code60 host tool ")));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const [directoryShadow, fileShadow, usable] = ["a", "b", "c"].map((name) =>
      join(root, name),
    ) as [string, string, string];
    for (const directory of [directoryShadow, fileShadow, usable]) await mkdir(directory);
    // Windows runs a file for its extension, not its mode: there the shadows are a directory
    // with a command's name and a file without an executable extension.
    const command = onWindows ? "tool.cmd" : "tool";
    await mkdir(join(directoryShadow, command));
    await writeFile(join(fileShadow, "tool"), "#!/bin/sh\n");
    await chmod(join(fileShadow, "tool"), 0o644);
    await writeFile(join(usable, command), "#!/bin/sh\n");
    await chmod(join(usable, command), 0o755);
    expect(await findHostTool("tool", [directoryShadow, fileShadow, usable].join(delimiter))).toBe(
      join(usable, command),
    );
  });
});

describe("waitForCondition", () => {
  it("returns as soon as the condition yields a value", async () => {
    let calls = 0;
    const value = await waitForCondition(
      "the third call",
      () => (++calls >= 3 ? calls : undefined),
      UNIT_CONDITION_WAIT_MS,
      1,
    );
    expect(value).toBe(3);
  });

  it("treats a throwing check as not yet, and reports the last error on timeout", async () => {
    await expect(
      waitForCondition(
        "a readiness file",
        () => {
          throw new Error("ENOENT");
        },
        30,
        5,
      ),
    ).rejects.toThrow("Timed out after 30 ms waiting for a readiness file; last error: ENOENT");
  });

  it("names what never happened when the condition never holds", async () => {
    await expect(waitForCondition("the server to listen", () => false, 20, 5)).rejects.toThrow(
      "waiting for the server to listen",
    );
  });
});

describe("child process leak checks", () => {
  it("reports a child left running and passes once it is gone", async () => {
    const before = await childProcesses();
    // Windows has no sleep command; an idle Node process stands in for it there.
    const child = onWindows
      ? spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
      : spawn("sleep", ["30"], { stdio: "ignore" });
    const pid = child.pid ?? 0;
    cleanups.push(async () => void child.kill());
    await waitForCondition(
      "the child to be listed",
      async () => (await childProcesses()).some((entry) => entry.pid === pid),
      PROCESS_CONDITION_WAIT_MS,
    );
    await expect(expectNoLeakedChildren(before)).rejects.toThrow(
      `leaked 1 child process(es): ${pid} `,
    );
    child.kill();
    await waitForCondition(
      "the child to be gone",
      async () => !(await childProcesses()).some((entry) => entry.pid === pid),
      PROCESS_CONDITION_WAIT_MS,
    );
    await expectNoLeakedChildren(before);
  });

  it("compares snapshots by pid", () => {
    const a = { pid: 1, command: "a" };
    const b = { pid: 2, command: "b" };
    expect(leakedChildren([a], [a, b])).toEqual([b]);
    expect(leakedChildren([a, b], [a])).toEqual([]);
  });
});

describe("synthetic secrets", () => {
  it("joins parts at runtime so the literal never appears in source", () => {
    expect(syntheticSecret("sk", "or", "v1", "fixture")).toBe("sk-or-v1-fixture");
  });
});
