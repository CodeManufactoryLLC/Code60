import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopWorkflows, type FactoryBuilds } from "../src/application/index.js";
import { type CoreDeps, defaultDeps } from "../src/core/index.js";
import { factoryBuilds, startFactoryLoop } from "../src/gateway/factory-builds.js";
import { createGit } from "../src/git/index.js";
import { FakeAgents } from "./fakes.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A Factory build makes a worktree and runs two agent turns before it settles. */
const BUILD_WAIT_MS = 10_000;

async function setup(defaultProvider: string | null = "claude") {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "c60-factory-")));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  await fs.mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git("init", "-b", "main");
  git("config", "user.email", "test@code60.dev");
  git("config", "user.name", "Code60 Test");
  await fs.writeFile(join(repo, "README.md"), "# Base\n");
  git("add", ".");
  git("commit", "-m", "init");
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
  };
  let hang = false;
  const agents = new FakeAgents((text, session) => {
    if (hang) return "hang";
    session.update({
      type: "message",
      text: JSON.stringify(
        text.includes("Independently verify")
          ? { kind: "verdict", decision: "accept", reason: "Verified" }
          : { kind: "result", summary: "Built" },
      ),
    });
    return "end_turn";
  });
  const deps: CoreDeps = { ...defaultDeps(), agents };
  const workflows = new DesktopWorkflows(
    env,
    deps,
    async () => null,
    async () => ({ message: "ok" }),
    {
      list: () => ({
        providers: [{ id: "claude", name: "Claude", ready: true }],
        defaultProvider: "claude",
      }),
      resolve: (providerId, cwd) => ({ name: providerId, command: ["fake-claude"], cwd }),
    },
  );
  cleanups.push(() => workflows.close());
  const delivery = {
    pushFactoryBranch: vi.fn(async () => "a".repeat(40)),
    openFactoryPullRequest: vi.fn(async () => ({ repository: "acme/widgets", number: 12 })),
  };
  const builds = factoryBuilds(workflows, () => defaultProvider, delivery);
  const input = (workflowId = randomUUID()): Parameters<FactoryBuilds["start"]>[0] => ({
    workflowId,
    taskId: randomUUID(),
    specId: randomUUID(),
    specRevision: 7,
    name: "Inbox alerts",
    repository: repo,
    baseBranch: "main",
    branch: `code60/factory-${workflowId}`,
    tasks: [{ name: "Add the store", instructions: "Add it", verify: "It exists", checks: [] }],
    autoApprove: false,
    maxMinutes: 90,
  });
  return {
    workflows,
    builds,
    input,
    git,
    hold: () => {
      hang = true;
    },
  };
}

describe("Factory builds as workflows", () => {
  it("runs a build on the Factory's branch and reports how it ended", async () => {
    const { workflows, builds, input, git } = await setup();
    const build = input();
    const repo = build.repository;
    expect(await builds.state(build.workflowId)).toBe("missing");
    expect(await builds.start(build)).toBe("started");
    await vi.waitFor(async () => expect(await builds.state(build.workflowId)).toBe("completed"), {
      timeout: BUILD_WAIT_MS,
    });
    const record = await workflows.readScheduledState(build.workflowId);
    expect(record).toMatchObject({
      name: "Inbox alerts",
      branch: build.branch,
      baseBranch: "main",
      origin: {
        kind: "factory",
        taskId: build.taskId,
        specId: build.specId,
        specRevision: 7,
      },
      definition: { autoApprove: false, workflowTimeoutMinutes: 90, repairs: 2, retries: 2 },
    });
    expect(git("branch", "--list", build.branch)).toContain(build.branch);

    // The branch a build leaves is one the Factory's push accepts (SEC-4.5.11).
    const origin = join(repo, "..", "origin.git");
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git("remote", "add", "origin", origin);
    const tip = git("rev-parse", `refs/heads/${build.branch}`);
    await createGit().pushFactoryBranch?.(repo, build.branch, tip);
    expect(
      execFileSync("git", ["-C", origin, "rev-parse", `refs/heads/${build.branch}`])
        .toString()
        .trim(),
    ).toBe(tip);
  });

  it("says busy while another workflow uses the checkout, and cancels a build", async () => {
    const { builds, input, hold } = await setup();
    hold();
    const first = input();
    expect(await builds.start(first)).toBe("started");
    expect(await builds.state(first.workflowId)).toBe("running");
    expect(await builds.start(input())).toBe("busy");
    await builds.cancel(first.workflowId);
    await vi.waitFor(async () => expect(await builds.state(first.workflowId)).toBe("cancelled"), {
      timeout: BUILD_WAIT_MS,
    });
  });

  it("refuses to start without a verified provider or a base branch", async () => {
    const none = await setup(null);
    await expect(none.builds.start(none.input())).rejects.toThrow(
      "Connect a verified provider first.",
    );
    const { builds, input } = await setup();
    await expect(builds.start({ ...input(), baseBranch: "missing" })).rejects.toThrow(
      "The base branch missing does not exist in this repository. Change it in the Factory's settings.",
    );
  });
});

describe("Factory loop", () => {
  it("ticks until stopped and survives a tick that fails", async () => {
    let ticks = 0;
    const stop = startFactoryLoop(async () => {
      ticks++;
      if (ticks === 1) throw new Error("No database");
    }, 1);
    await vi.waitFor(() => expect(ticks).toBeGreaterThan(2));
    stop();
    const seen = ticks;
    await new Promise((resolve) => setImmediate(resolve));
    expect(ticks).toBe(seen);
  });
});
