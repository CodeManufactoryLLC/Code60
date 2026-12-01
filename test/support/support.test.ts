import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROCESS_CONDITION_WAIT_MS, UNIT_CONDITION_WAIT_MS } from "./budgets.js";
import {
  createHermeticEnvironment,
  findHostTool,
  type HermeticEnvironment,
} from "./hermetic-env.js";
import { waitForCondition } from "./poll.js";
import { childProcesses, expectNoLeakedChildren, leakedChildren } from "./process-leaks.js";
import { syntheticSecret } from "./synthetic-secrets.js";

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
      expect(env[name]?.startsWith(`${home}/`)).toBe(true);
    const entries = env.PATH?.split(":") ?? [];
    expect(entries.slice(-2)).toEqual(["/usr/bin", "/bin"]);
    for (const entry of (process.env.PATH ?? "").split(":"))
      if (!["/usr/bin", "/bin"].includes(entry)) expect(entries).not.toContain(entry);
  });

  it("links only the requested tools and removes everything on cleanup", async () => {
    const hermetic = await createHermeticEnvironment({ tools: ["node"] });
    const toolBin = hermetic.env.PATH?.split(":")[1] ?? "";
    expect(await realpath(join(toolBin, "node"))).toBe(await realpath(process.execPath));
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
    await mkdir(join(directoryShadow, "tool"));
    await writeFile(join(fileShadow, "tool"), "#!/bin/sh\n");
    await chmod(join(fileShadow, "tool"), 0o644);
    await writeFile(join(usable, "tool"), "#!/bin/sh\n");
    await chmod(join(usable, "tool"), 0o755);
    expect(await findHostTool("tool", [directoryShadow, fileShadow, usable].join(":"))).toBe(
      join(usable, "tool"),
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
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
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
