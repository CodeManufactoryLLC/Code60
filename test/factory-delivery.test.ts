import { describe, expect, it, vi } from "vitest";
import type { GithubService } from "../src/application/github.js";
import { HostGithub, type HostGithubPorts } from "../src/application/host-github.js";
import { FACTORY_LIMITS } from "../src/contracts/index.js";
import { factoryBuilds } from "../src/gateway/factory-builds.js";
import { USER_ERROR_TEXT_BYTES } from "../src/platform/index.js";

const COMMIT = "c".repeat(40);
const BRANCH = "code60/factory-01900000-0000-4000-8000-000000000001";
const PULL = { head: BRANCH, base: "main", title: "Inbox alerts", body: "## Intent" };
const SIGNED_IN = { token: "ghu_factory_delivery", repository: { owner: "acme", name: "widgets" } };
const CHECKS = { state: "success", total: 2, failed: 0, pending: 0 } as const;
const COMMIT_CHECKS = { ...CHECKS, runs: [{ name: "test", state: "passed" as const }] };
const STATE = {
  id: "PR_1",
  state: "open",
  head: COMMIT,
  branch: BRANCH,
  base: "main",
  queue: false,
  inQueue: false,
  mergeCommit: null,
  mergeable: "yes",
  checks: CHECKS,
  required: null,
} as const;
/** The merge half of the delivery, for tests about the other half. */
const merging = {
  fetchFactoryBase: async () => COMMIT,
  factoryStageLabel: async () => {},
  factoryPull: async () => STATE,
  factoryCommitChecks: async () => COMMIT_CHECKS,
  factoryRerun: async () => 1,
  factoryMerge: async () => ({ done: true, problem: null, uncertain: false, queued: false }),
};

function facade(open = true) {
  const owner = { key: "/repo", closed: !open, state: { workspace: { dir: "/repo" } } };
  const git = {
    resolveCommit: vi.fn(async () => COMMIT),
    pushFactoryBranch: vi.fn(async () => {}),
    fetchFactoryBase: vi.fn(async () => COMMIT),
  };
  const service = {
    factoryPushCredential: vi.fn(async () => SIGNED_IN),
    openFactoryPullRequest: vi.fn(async () => ({ repository: "acme/widgets", number: 12 })),
    factoryPull: vi.fn(async () => STATE),
    factoryCommitChecks: vi.fn(async () => COMMIT_CHECKS),
    factoryRerun: vi.fn(async () => 2),
    factoryStageLabel: vi.fn(async () => {}),
    factoryMerge: vi.fn(async () => ({
      done: true,
      problem: null,
      uncertain: false,
      queued: false,
    })),
  };
  const run = vi.fn((_owner: unknown, act: () => unknown) => act());
  const page = new HostGithub({
    githubService: service as unknown as GithubService,
    projects: { all: () => [owner], run } as unknown as HostGithubPorts["projects"],
    knownProjects: () => [],
    git,
  });
  return { page, git, service, run };
}

describe("Factory delivery through the application", () => {
  it("pushes the tip of the branch of an open project with the GitHub sign-in", async () => {
    const { page, git, service, run } = facade();
    expect(await page.pushFactoryBranch("/repo", BRANCH)).toBe(COMMIT);
    expect(git.resolveCommit).toHaveBeenCalledExactlyOnceWith("/repo", `refs/heads/${BRANCH}`);
    expect(service.factoryPushCredential).toHaveBeenCalledExactlyOnceWith("/repo");
    expect(git.pushFactoryBranch).toHaveBeenCalledExactlyOnceWith(
      "/repo",
      BRANCH,
      COMMIT,
      BRANCH,
      SIGNED_IN,
    );
    expect(run).toHaveBeenCalledOnce();
  });

  it("does not push without a GitHub sign-in, and says so", async () => {
    const { page, git, service } = facade();
    service.factoryPushCredential.mockRejectedValueOnce(
      new Error("GitHub is not connected. Ask the user to connect it on Settings → GitHub."),
    );
    await expect(page.pushFactoryBranch("/repo", BRANCH)).rejects.toThrow("not connected");
    expect(git.pushFactoryBranch).not.toHaveBeenCalled();
  });

  it("fetches the base branch with the sign-in for the open project only, keeping Git's words beside the fixed message (KB-SUB-002)", async () => {
    const { page, git, service } = facade();
    expect(await page.fetchFactoryBase("/repo", "main")).toBe(COMMIT);
    expect(git.fetchFactoryBase).toHaveBeenCalledExactlyOnceWith("/repo", "main", SIGNED_IN);
    git.fetchFactoryBase.mockRejectedValueOnce(
      new Error("fatal: unable to access 'https://user:SECRET@github.com/acme/widgets'"),
    );
    const error = await page.fetchFactoryBase("/repo", "main").catch((cause: unknown) => cause);
    expect((error as Error).message).toMatch(
      /^Git could not read the branch main of acme\/widgets on GitHub\./,
    );
    expect((error as Error).message).not.toContain("SECRET");
    // Git's words go beside the message, for the person, with the address's credential redacted.
    expect((error as { detail?: string }).detail).toContain("fatal: unable to access");
    expect((error as { detail?: string }).detail).not.toContain("SECRET");
    service.factoryPushCredential.mockRejectedValueOnce(new Error("GitHub is not connected."));
    await expect(page.fetchFactoryBase("/repo", "main")).rejects.toThrow("not connected");
    expect(git.fetchFactoryBase).toHaveBeenCalledTimes(2);
    await expect(facade(false).page.fetchFactoryBase("/repo", "main")).rejects.toThrow(
      "no longer open",
    );
  });

  it("keeps the message fixed, and passes on what Git said only redacted and bounded, as detail", async () => {
    const { page, git } = facade();
    // The push runs with the sign-in's token in an Authorization header. Git does not
    // print it, and if any form of it did reach the output, it is redacted before it is shown.
    const token = ["ghs", "Ab9x".repeat(9)].join("_");
    const header = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    git.pushFactoryBranch.mockRejectedValueOnce(
      new Error(
        [
          "git push failed: remote: Permission to acme/widgets.git denied.",
          `fatal: unable to access 'https://x-access-token:${token}@github.com/acme/widgets/'`,
          `http.https://github.com/.extraheader=${header}`,
          `bearer: Bearer ${token}`,
          "z".repeat(10_000),
        ].join("\n"),
      ),
    );
    const error = await page.pushFactoryBranch("/repo", BRANCH).catch((cause: unknown) => cause);
    expect((error as Error).message).toMatch(
      /^Git could not push the branch to acme\/widgets on GitHub\./,
    );
    expect((error as Error).message).not.toContain("Permission");
    const detail = (error as { detail?: string }).detail ?? "";
    expect(detail).toContain("remote: Permission to acme/widgets.git denied.");
    expect(detail).not.toContain(token);
    expect(detail).not.toContain(header.slice("Authorization: Basic ".length));
    expect(Buffer.byteLength(detail)).toBeLessThanOrEqual(USER_ERROR_TEXT_BYTES);
  });

  it("reads and merges only for an open project", async () => {
    const { page, service, run } = facade();
    const merge = { number: 12, head: COMMIT, method: "squash", requireChecks: true } as const;
    expect(await page.factoryPull("/repo", 12)).toBe(STATE);
    expect(await page.factoryCommitChecks("/repo", COMMIT)).toBe(COMMIT_CHECKS);
    expect(await page.factoryMerge("/repo", merge)).toMatchObject({ done: true });
    const rerun = { number: 12, head: COMMIT };
    expect(await page.factoryRerun("/repo", rerun)).toBe(2);
    expect(service.factoryRerun).toHaveBeenCalledExactlyOnceWith("/repo", rerun);
    expect(service.factoryPull).toHaveBeenCalledExactlyOnceWith("/repo", 12);
    expect(service.factoryCommitChecks).toHaveBeenCalledExactlyOnceWith("/repo", COMMIT);
    expect(service.factoryMerge).toHaveBeenCalledExactlyOnceWith("/repo", merge);
    expect(run).toHaveBeenCalledTimes(4);
    const closed = facade(false);
    await expect(closed.page.factoryRerun("/repo", rerun)).rejects.toThrow("no longer open");
    await expect(closed.page.factoryPull("/repo", 12)).rejects.toThrow("no longer open");
    await expect(closed.page.factoryCommitChecks("/repo", COMMIT)).rejects.toThrow(
      "no longer open",
    );
    await expect(closed.page.factoryMerge("/repo", merge)).rejects.toThrow("no longer open");
    expect(closed.service.factoryMerge).not.toHaveBeenCalled();
  });

  it("sends nothing for a project that is not open", async () => {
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
      knownProjects: () => [],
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
    expect(git.pushFactoryBranch).toHaveBeenCalledExactlyOnceWith(
      "/repo",
      repair,
      COMMIT,
      BRANCH,
      SIGNED_IN,
    );
    const write = vi.fn(async () => ({ done: true, problem: null, uncertain: false }));
    const commenting = new HostGithub({
      githubService: { write } as unknown as GithubService,
      knownProjects: () => [],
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

  it("labels only for an open project (KB-SUB-002)", async () => {
    const { page, service, run } = facade();
    await page.factoryStageLabel("/repo", 5, "code60:building");
    expect(service.factoryStageLabel).toHaveBeenCalledExactlyOnceWith(
      "/repo",
      5,
      "code60:building",
    );
    expect(run).toHaveBeenCalledOnce();
    const closed = facade(false);
    await expect(closed.page.factoryStageLabel("/repo", 5, null)).rejects.toThrow("no longer open");
    expect(closed.service.factoryStageLabel).not.toHaveBeenCalled();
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

  it("fetches the base branch, then merges it into the build, with Git's words only as detail (KB-SUB-002)", async () => {
    const order: string[] = [];
    const merged = { commit: COMMIT, merged: true, conflicts: ["src/inbox.ts"] };
    const mergeScheduledBase = vi.fn(async (id: string, base: string) => {
      order.push(`merge ${id} ${base}`);
      return merged;
    });
    const port = factoryBuilds(
      { mergeScheduledBase } as unknown as Parameters<typeof factoryBuilds>[0],
      () => "claude",
      {
        pushFactoryBranch: async () => COMMIT,
        openFactoryPullRequest: async () => pull,
        commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
        review: async () => ({ decision: "approve", summary: "", findings: [] }),
        ...merging,
        fetchFactoryBase: async (directory, base) => {
          order.push(`fetch ${directory} ${base}`);
          return "b".repeat(40);
        },
      },
    );
    const input = { repository: "/repo", workflowId: "w1", base: "main" };
    expect(await port.update(input)).toEqual({ base: "b".repeat(40), conflicts: ["src/inbox.ts"] });
    expect(order).toEqual(["fetch /repo main", `merge w1 ${"b".repeat(40)}`]);
    mergeScheduledBase.mockRejectedValueOnce(new Error("fatal: /Users/someone/secret"));
    const failure = await port.update(input).catch((cause: unknown) => cause);
    expect((failure as Error).message).toMatch(
      /^Git could not merge the branch main into the build\.$/,
    );
    expect((failure as { detail?: string }).detail).toBe("fatal: /Users/someone/secret");
  });

  it("takes the newest commit of the pull request into the build, and reports what a rerun did", async () => {
    const takeScheduledHead = vi.fn(async (_id: string, _commit: string, _base: string) => COMMIT);
    const factoryRerun = vi.fn(async () => 1);
    const port = factoryBuilds(
      { takeScheduledHead } as unknown as Parameters<typeof factoryBuilds>[0],
      () => "claude",
      {
        pushFactoryBranch: async () => COMMIT,
        openFactoryPullRequest: async () => pull,
        commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
        review: async () => ({ decision: "approve", summary: "", findings: [] }),
        ...merging,
        factoryRerun,
        fetchFactoryBase: async (_directory, branch) => (branch === "main" ? "b" : "f").repeat(40),
      },
    );
    const input = { repository: "/repo", workflowId: "w1", base: "main", branch: BRANCH };
    expect(await port.takeHead(input)).toEqual({ commit: "f".repeat(40), base: COMMIT });
    expect(takeScheduledHead).toHaveBeenCalledExactlyOnceWith("w1", "f".repeat(40), "b".repeat(40));
    takeScheduledHead.mockRejectedValueOnce(new Error("fatal: would be overwritten"));
    await expect(port.takeHead(input)).rejects.toMatchObject({
      message: "Git could not bring the new commit into the build's worktree.",
      detail: "fatal: would be overwritten",
    });
    const rerun = { number: 12, head: COMMIT };
    expect(await port.rerun("/repo", rerun)).toEqual({ outcome: "done" });
    factoryRerun.mockResolvedValueOnce(0);
    expect(await port.rerun("/repo", rerun)).toMatchObject({
      outcome: "failed",
      reason: expect.stringContaining("no failed run"),
    });
    factoryRerun.mockRejectedValueOnce(new Error("GitHub is not connected."));
    expect(await port.rerun("/repo", rerun)).toEqual({
      outcome: "failed",
      reason: "GitHub is not connected.",
    });
  });

  it("commits what the workflow left before it pushes, reads the whole diff, and has the reviewer read the reviewed commit", async () => {
    const order: string[] = [];
    const exported: unknown[][] = [];
    const port = factoryBuilds(
      {
        commitScheduled: async (id: string, message: string) => {
          order.push(`commit ${id} ${message}`);
          return COMMIT;
        },
        readScheduledDiffFrom: async (id: string, from: string) => ({
          text: `${id} ${from}`,
          head: COMMIT,
          branch: BRANCH,
        }),
        exportScheduledTree: async (...args: unknown[]) => {
          exported.push(args);
          return { files: 1, skipped: 0 };
        },
      } as unknown as Parameters<typeof factoryBuilds>[0],
      () => "claude",
      {
        pushFactoryBranch: async (directory, branch, target) => {
          order.push(`push ${directory} ${branch} ${target}`);
          return COMMIT;
        },
        openFactoryPullRequest: async () => pull,
        commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
        review: async (_input, _onText, _workflowId, files) => {
          await files("/review/repo", new AbortController().signal);
          return { decision: "approve", summary: "", findings: [] };
        },
        ...merging,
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
    expect(await port.diff("w2", "w1")).toEqual({ text: "w2 w1", head: COMMIT });
    const review = { title: "Inbox", intent: "", requirements: [], notes: "", diff: "w2 w1" };
    await port.review(review, undefined, "w2", COMMIT);
    // The files are the reviewed commit's, from the workflow at that commit; never a branch name.
    expect(exported).toEqual([["w2", COMMIT, "/review/repo", expect.any(AbortSignal)]]);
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
          ...merging,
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
      ...merging,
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

describe("Factory stage labels through the gateway", () => {
  const port = (factoryStageLabel: () => Promise<void>) =>
    factoryBuilds({} as Parameters<typeof factoryBuilds>[0], () => "claude", {
      pushFactoryBranch: async () => COMMIT,
      openFactoryPullRequest: async () => ({ repository: "acme/widgets", number: 12 }),
      commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
      review: async () => ({ decision: "approve", summary: "", findings: [] }),
      ...merging,
      factoryStageLabel,
    });

  it("passes a label through, and says whether a failure may have reached GitHub", async () => {
    const delivered = vi.fn(async () => {});
    await port(delivered).label("/repo", 5, "code60:queued");
    expect(delivered).toHaveBeenCalledExactlyOnceWith("/repo", 5, "code60:queued");
    for (const [thrown, uncertain, words] of [
      [new Error("GitHub refused this change."), false, "GitHub refused this change."],
      [
        Object.assign(new Error("Could not reach GitHub."), { uncertain: true }),
        true,
        "Could not reach GitHub.",
      ],
      ["odd", false, "GitHub could not be asked."],
    ] as const) {
      const error = await port(async () => {
        throw thrown;
      })
        .label("/repo", 5, null)
        .catch((cause: unknown) => cause);
      expect(error).toMatchObject({
        message: `Could not set the stage label on #5. ${words}`,
        uncertain,
      });
    }
  });
});

describe("Factory merge through the gateway", () => {
  const port = (factoryMerge: () => Promise<Record<string, unknown>>) =>
    factoryBuilds(
      {
        readScheduledPathsFrom: async (id: string, from: string, commit: string) => [
          `${id} ${from} ${commit}`,
        ],
      } as unknown as Parameters<typeof factoryBuilds>[0],
      () => "claude",
      {
        pushFactoryBranch: async () => COMMIT,
        openFactoryPullRequest: async () => ({ repository: "acme/widgets", number: 12 }),
        commentFactoryPullRequest: async () => ({ done: true, uncertain: false }),
        review: async () => ({ decision: "approve", summary: "", findings: [] }),
        ...merging,
        factoryMerge: factoryMerge as never,
      },
    );
  const merge = { number: 12, head: COMMIT, method: "squash", requireChecks: true } as const;

  it("reads the pull request, the checks and the changed paths", async () => {
    const builds = port(async () => ({}));
    expect(await builds.pull("/repo", 12)).toEqual({
      state: "open",
      head: COMMIT,
      base: "main",
      mergeable: "yes",
      inQueue: false,
      mergeCommit: null,
      checks: "success",
    });
    expect(await builds.checks("/repo", COMMIT)).toEqual({
      state: "success",
      runs: [{ name: "test", state: "passed" }],
    });
    expect(await builds.paths("w2", "w1", COMMIT)).toEqual([`w2 w1 ${COMMIT}`]);
  });

  it("passes on at most the Factory's limit of check runs, with bounded names", async () => {
    const runs = Array.from({ length: FACTORY_LIMITS.checkRuns + 5 }, (_, index) => ({
      name: `${index}`.padEnd(FACTORY_LIMITS.checkRunName + 5, "x"),
      state: "running" as const,
    }));
    const read = await factoryBuilds(
      {} as unknown as Parameters<typeof factoryBuilds>[0],
      () => "claude",
      {
        ...merging,
        factoryCommitChecks: async () => ({ ...CHECKS, state: "pending" as const, runs }),
      } as unknown as Parameters<typeof factoryBuilds>[2],
    ).checks("/repo", COMMIT);
    expect(read.state).toBe("pending");
    expect(read.runs).toHaveLength(FACTORY_LIMITS.checkRuns);
    expect(read.runs[0]?.name).toHaveLength(FACTORY_LIMITS.checkRunName);
  });

  it("names each outcome of a merge and never throws", async () => {
    const answer = { done: false, problem: "conflict", uncertain: false, queued: false };
    const seen = [];
    for (const result of [
      async () => ({ ...answer, done: true, problem: null }),
      async () => ({ ...answer, done: true, problem: null, queued: true }),
      async () => ({ ...answer, reason: "The pull request is not open." }),
      async () => answer,
      async () => ({ ...answer, problem: "network", uncertain: true }),
      async () => {
        throw new Error("GitHub is not connected.");
      },
    ])
      seen.push(await port(result).merge("/repo", merge));
    expect(seen).toEqual([
      { outcome: "merged" },
      { outcome: "queued" },
      { outcome: "refused", reason: "The pull request is not open." },
      { outcome: "failed", reason: "GitHub refused the merge." },
      { outcome: "unknown", reason: "GitHub did not answer." },
      { outcome: "refused", reason: "GitHub is not connected." },
    ]);
  });
});
