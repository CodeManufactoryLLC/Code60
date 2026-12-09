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
    expect(git.pushFactoryBranch).toHaveBeenCalledExactlyOnceWith("/repo", BRANCH, COMMIT, BRANCH);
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

  it("pushes a repair to its task's branch and comments on the Factory's pull request", async () => {
    const { page, git } = facade();
    const repair = "code60/factory-01900000-0000-4000-8000-000000000002";
    await page.pushFactoryBranch("/repo", repair, BRANCH);
    expect(git.pushFactoryBranch).toHaveBeenCalledExactlyOnceWith("/repo", repair, COMMIT, BRANCH);
    const write = vi.fn(async () => ({ done: true, problem: null, uncertain: false }));
    const commenting = new HostGithub({
      githubService: { write } as unknown as GithubService,
      projects: {
        all: () => [{ key: "/repo", closed: false, state: { workspace: { dir: "/repo" } } }],
        run: (_owner: unknown, act: () => unknown) => act(),
      } as unknown as HostGithubPorts["projects"],
    });
    expect(await commenting.commentFactoryPullRequest("/repo", 12, "Findings")).toMatchObject({
      done: true,
    });
    expect(write).toHaveBeenCalledExactlyOnceWith("/repo", {
      action: "comment",
      target: "pull",
      number: 12,
      body: "Findings",
    });
    await expect(commenting.commentFactoryPullRequest("/other", 12, "x")).rejects.toThrow(
      "no longer open",
    );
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
  const pull = { repository: "acme/widgets", number: 12 };

  it("commits what the workflow left before it pushes, and reads the diff within the limit", async () => {
    const order: string[] = [];
    const port = factoryBuilds(
      {
        commitScheduled: async (id: string, message: string) => {
          order.push(`commit ${id} ${message}`);
          return COMMIT;
        },
        readScheduledDiffFrom: async (id: string, from: string, limit: number) => ({
          text: `${id} ${from} ${limit}`,
          truncated: false,
          head: COMMIT,
          branch: BRANCH,
        }),
      } as unknown as Parameters<typeof factoryBuilds>[0],
      () => "claude",
      {
        pushFactoryBranch: async (directory, branch, target) => {
          order.push(`push ${directory} ${branch} ${target}`);
          return COMMIT;
        },
        openFactoryPullRequest: async () => pull,
        commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
        review: async () => ({ decision: "approve", summary: "", findings: [] }),
      },
    );
    expect(
      await port.push({
        repository: "/repo",
        workflowId: "w1",
        branch: BRANCH,
        target: BRANCH,
        message: "Inbox alerts",
      }),
    ).toBe(COMMIT);
    expect(order).toEqual(["commit w1 Inbox alerts", `push /repo ${BRANCH} ${BRANCH}`]);
    expect(await port.diff("w2", "w1")).toEqual({
      text: "w2 w1 150000",
      truncated: false,
      head: COMMIT,
    });
  });

  it("reports a comment as done, failed or unknown and never throws", async () => {
    const answers = [
      async () => ({ done: true, uncertain: false }),
      async () => ({ done: false, uncertain: false }),
      async () => ({ done: false, uncertain: true }),
      async () => {
        throw new Error("GitHub is not connected.");
      },
    ];
    const seen: string[] = [];
    for (const commentFactoryPullRequest of answers)
      seen.push(
        await factoryBuilds(workflows, () => "claude", {
          pushFactoryBranch: async () => COMMIT,
          openFactoryPullRequest: async () => pull,
          commentFactoryPullRequest,
          review: async () => ({ decision: "approve", summary: "", findings: [] }),
        }).comment("/repo", 12, "Findings"),
      );
    expect(seen).toEqual(["done", "failed", "unknown", "failed"]);
  });
  const builds = (openFactoryPullRequest: () => Promise<{ repository: string; number: number }>) =>
    factoryBuilds(workflows, () => "claude", {
      pushFactoryBranch: async () => COMMIT,
      openFactoryPullRequest,
      commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
      review: async () => ({ decision: "approve", summary: "", findings: [] }),
    });

  it("passes the push and the opened pull request through", async () => {
    const port = builds(async () => ({ repository: "acme/widgets", number: 12 }));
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
