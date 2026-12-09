import { describe, expect, it, vi } from "vitest";
import type { GithubService } from "../src/application/github.js";
import { HostGithub, type HostGithubPorts } from "../src/application/host-github.js";
import { factoryBuilds } from "../src/gateway/factory-builds.js";

const COMMIT = "c".repeat(40);
const BRANCH = "code60/factory-01900000-0000-4000-8000-000000000001";
const PULL = { head: BRANCH, base: "main", title: "Inbox alerts", body: "## Intent" };

function facade(open = true) {
  const owner = { key: "/repo", closed: !open, state: { workspace: { dir: "/repo" } } };
  const git = {
    resolveCommit: vi.fn(async () => COMMIT),
    pushFactoryBranch: vi.fn(async () => {}),
  };
  const service = {
    openFactoryPullRequest: vi.fn(async () => ({ repository: "acme/widgets", number: 12 })),
  };
  const run = vi.fn((_owner: unknown, act: () => unknown) => act());
  const page = new HostGithub({
    githubService: service as unknown as GithubService,
    projects: { all: () => [owner], run } as unknown as HostGithubPorts["projects"],
    git,
  });
  return { page, git, service, run };
}

describe("Factory delivery through the application", () => {
  it("pushes the tip of the branch of an open project (SEC-4.5.11)", async () => {
    const { page, git, run } = facade();
    expect(await page.pushFactoryBranch("/repo", BRANCH)).toBe(COMMIT);
    expect(git.resolveCommit).toHaveBeenCalledExactlyOnceWith("/repo", `refs/heads/${BRANCH}`);
    expect(git.pushFactoryBranch).toHaveBeenCalledExactlyOnceWith("/repo", BRANCH, COMMIT);
    expect(run).toHaveBeenCalledOnce();
  });

  it("does not pass on what Git said: it can carry the remote's address", async () => {
    const { page, git } = facade();
    git.pushFactoryBranch.mockRejectedValueOnce(
      new Error("fatal: unable to access 'https://user:SECRET@github.com/acme/widgets'"),
    );
    const error = await page.pushFactoryBranch("/repo", BRANCH).catch((cause: unknown) => cause);
    expect((error as Error).message).toMatch(/^Git could not push the branch to origin\./);
    expect((error as Error).message).not.toContain("SECRET");
  });

  it("sends nothing for a project that is not open (SEC-2.3.7)", async () => {
    for (const { page, git, service } of [facade(false)]) {
      await expect(page.pushFactoryBranch("/repo", BRANCH)).rejects.toThrow("no longer open");
      await expect(page.openFactoryPullRequest("/repo", PULL)).rejects.toThrow("no longer open");
      expect(git.pushFactoryBranch).not.toHaveBeenCalled();
      expect(service.openFactoryPullRequest).not.toHaveBeenCalled();
    }
    const other = facade();
    await expect(other.page.pushFactoryBranch("/elsewhere", BRANCH)).rejects.toThrow(
      "no longer open",
    );
    expect(other.git.resolveCommit).not.toHaveBeenCalled();
  });

  it("cannot push in a build without the Factory's push", async () => {
    const page = new HostGithub({
      githubService: {} as GithubService,
      projects: {
        all: () => [{ key: "/repo", closed: false, state: { workspace: { dir: "/repo" } } }],
      } as unknown as HostGithubPorts["projects"],
    });
    await expect(page.pushFactoryBranch("/repo", BRANCH)).rejects.toThrow("cannot push");
  });

  it("opens the pull request of an open project", async () => {
    const { page, service } = facade();
    expect(await page.openFactoryPullRequest("/repo", PULL)).toEqual({
      repository: "acme/widgets",
      number: 12,
    });
    expect(service.openFactoryPullRequest).toHaveBeenCalledExactlyOnceWith("/repo", PULL);
  });
});

describe("Factory delivery as the Factory sees it", () => {
  const workflows = {} as Parameters<typeof factoryBuilds>[0];
  const builds = (openFactoryPullRequest: () => Promise<{ repository: string; number: number }>) =>
    factoryBuilds(workflows, () => "claude", {
      pushFactoryBranch: async () => COMMIT,
      openFactoryPullRequest,
    });

  it("passes the push and the opened pull request through", async () => {
    const port = builds(async () => ({ repository: "acme/widgets", number: 12 }));
    expect(await port.push("/repo", BRANCH)).toBe(COMMIT);
    expect(await port.openPullRequest("/repo", PULL)).toEqual({
      outcome: "done",
      repository: "acme/widgets",
      number: 12,
    });
  });

  it("tells a refusal from an outcome nobody knows", async () => {
    const refused = builds(async () => {
      throw new Error("GitHub is not connected.");
    });
    expect(await refused.openPullRequest("/repo", PULL)).toEqual({
      outcome: "failed",
      reason: "GitHub is not connected.",
    });
    const silent = builds(async () => {
      throw Object.assign(new Error("Could not reach GitHub."), { uncertain: true });
    });
    expect(await silent.openPullRequest("/repo", PULL)).toEqual({
      outcome: "unknown",
      reason: "Could not reach GitHub.",
    });
    const odd = builds(async () => {
      throw "odd";
    });
    expect(await odd.openPullRequest("/repo", PULL)).toEqual({
      outcome: "failed",
      reason: "GitHub could not be asked.",
    });
  });
});
