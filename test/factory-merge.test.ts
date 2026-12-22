import { describe, expect, it } from "vitest";
import { GithubService } from "../src/application/github.js";
import {
  GITHUB_FACTORY_COMMIT_QUERY,
  GITHUB_FACTORY_ENQUEUE_MUTATION,
  GITHUB_FACTORY_PULL_COUNTS_QUERY,
  GITHUB_FACTORY_PULL_QUERY,
  GITHUB_OVERVIEW_QUERY,
  octokitGithub,
} from "../src/application/github-octokit.js";
import { GITHUB_COMMIT_CHECK_NAME, GITHUB_COMMIT_CHECK_RUNS } from "../src/contracts/index.js";
import { fakeGithub, json, readOnlyRequest, signedInKeychain } from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const TOKEN = syntheticSecret("github", "sign-in", "client", "fixture");
const HEAD = "a".repeat(40);
const MERGED = "b".repeat(40);
const BRANCH = "code60/factory-01900000-0000-4000-8000-000000000001";
const repository = { owner: "acme", name: "widgets" };

const rollup = (runs: Record<string, number>) => ({
  contexts: {
    totalCount: Object.values(runs).reduce((sum, count) => sum + count, 0),
    checkRunCountsByState: Object.entries(runs).map(([state, count]) => ({ state, count })),
    statusContextCountsByState: [],
  },
});
const PASSED = rollup({ SUCCESS: 2, SKIPPED: 1 });
/** A rollup that lists each check, as GitHub answers the pull request read: `!` marks a required one. */
const listed = (checks: Record<string, string>) => {
  const entries = Object.entries(checks);
  const counts: Record<string, number> = {};
  for (const [, state] of entries) counts[state] = (counts[state] ?? 0) + 1;
  return {
    contexts: {
      ...rollup(counts).contexts,
      nodes: entries.map(([name, state]) => ({
        name: name.replace("!", ""),
        isRequired: name.endsWith("!"),
        ...(["QUEUED", "IN_PROGRESS"].includes(state)
          ? { status: state, conclusion: null }
          : { status: "COMPLETED", conclusion: state }),
      })),
    },
  };
};

/** A fake GitHub that answers the Factory's fixed documents from `pull`, changed in place. */
function github(overrides: Record<string, unknown> = {}) {
  const pull: Record<string, unknown> = {
    id: "PR_kwDO1",
    state: "OPEN",
    headRefOid: HEAD,
    headRefName: BRANCH,
    baseRefName: "main",
    isInMergeQueue: false,
    isMergeQueueEnabled: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    mergeCommit: null,
    statusCheckRollup: PASSED,
    ...overrides,
  };
  const state: { enqueue: () => Response; commit: unknown; pull: () => Response } = {
    pull: () => json({ data: { repository: { pullRequest: pull } } }),
    enqueue: () => json({ data: { enqueuePullRequest: { mergeQueueEntry: { id: "MQE_1" } } } }),
    commit: { oid: MERGED, statusCheckRollup: PASSED },
  };
  const fake = fakeGithub(TOKEN, {
    "/repos/acme/widgets/pulls/12/merge": () => json({ merged: true, sha: MERGED }),
  });
  const sent = () =>
    fake.requests.map((request) => {
      const body = JSON.parse(request.body ?? "{}") as { query?: string; variables?: unknown };
      return { path: request.url.pathname, method: request.method, ...body };
    });
  fake.state.routes["/graphql"] = () => {
    const { query } = sent().at(-1) ?? {};
    if (query === GITHUB_FACTORY_PULL_QUERY) return state.pull();
    if (query === GITHUB_FACTORY_PULL_COUNTS_QUERY)
      return json({ data: { repository: { pullRequest: pull } } });
    if (query === GITHUB_FACTORY_COMMIT_QUERY)
      return json({ data: { repository: { object: state.commit } } });
    if (query === GITHUB_FACTORY_ENQUEUE_MUTATION) return state.enqueue();
    return json({ errors: [{ message: "A document Code60 does not send" }] });
  };
  const service = new GithubService({
    credentials: signedInKeychain(TOKEN).port,
    fetch: fake.network,
    originUrl: async () => "https://github.com/acme/widgets",
    now: () => 1_800_000_000_000,
  });
  const changes = () => fake.requests.filter((request) => !readOnlyRequest(request));
  return { fake, pull, state, service, sent, changes, client: octokitGithub(fake.network) };
}

describe("the Factory's fixed GraphQL documents (SEC-4.5.4)", () => {
  it("holds exactly one mutation, which names the head commit GitHub must still see", () => {
    for (const query of [
      GITHUB_OVERVIEW_QUERY,
      GITHUB_FACTORY_PULL_QUERY,
      GITHUB_FACTORY_PULL_COUNTS_QUERY,
      GITHUB_FACTORY_COMMIT_QUERY,
    ]) {
      expect(query.trimStart().startsWith("query ")).toBe(true);
      expect(query).not.toMatch(/\bmutation\b/);
    }
    expect(GITHUB_FACTORY_ENQUEUE_MUTATION.match(/\bmutation\b/g)).toHaveLength(1);
    expect(GITHUB_FACTORY_ENQUEUE_MUTATION).toContain(
      "enqueuePullRequest(input: {pullRequestId: $pull, expectedHeadOid: $head})",
    );
    // Nothing that could skip the queue's or the branch's protection.
    expect(GITHUB_FACTORY_ENQUEUE_MUTATION).not.toMatch(/jump|bypass|admin/i);
  });

  it("reads whether the head still merges into the base branch (KB-SUB-002)", async () => {
    expect(GITHUB_FACTORY_PULL_QUERY).toMatch(/\bmergeable\b[\s\S]*\bmergeStateStatus\b/);
    for (const [mergeable, mergeStateStatus, read] of [
      ["MERGEABLE", "CLEAN", "yes"],
      ["MERGEABLE", "BLOCKED", "yes"],
      ["MERGEABLE", "BEHIND", "behind"],
      ["CONFLICTING", "DIRTY", "conflict"],
      // GitHub has not worked it out yet, or answers with a word Code60 does not know.
      ["UNKNOWN", "UNKNOWN", "unknown"],
      ["SOMETHING_NEW", "BEHIND", "unknown"],
    ] as const) {
      const { client } = github({ mergeable, mergeStateStatus });
      expect((await client.factoryPull(TOKEN, repository, 12)).mergeable).toBe(read);
    }
  });

  it("reads one pull request and the checks of one commit", async () => {
    const { client, pull, state, sent } = github({
      isMergeQueueEnabled: true,
      statusCheckRollup: rollup({ SUCCESS: 1, IN_PROGRESS: 1 }),
    });
    expect(await client.factoryPull(TOKEN, repository, 12)).toEqual({
      id: "PR_kwDO1",
      state: "open",
      head: HEAD,
      branch: BRANCH,
      base: "main",
      queue: true,
      inQueue: false,
      mergeCommit: null,
      mergeable: "yes",
      checks: { state: "pending", total: 2, failed: 0, pending: 1 },
      // The checks were not listed one by one, so which are required is not known.
      required: null,
    });
    Object.assign(pull, { state: "MERGED", mergeCommit: { oid: MERGED } });
    expect(await client.factoryPull(TOKEN, repository, 12)).toMatchObject({
      state: "merged",
      mergeCommit: MERGED,
    });
    pull.state = "CLOSED";
    expect((await client.factoryPull(TOKEN, repository, 12)).state).toBe("closed");
    expect(await client.commitChecks(TOKEN, repository, MERGED)).toEqual({
      state: "success",
      total: 3,
      failed: 0,
      pending: 0,
      runs: [],
    });
    state.commit = { oid: MERGED, statusCheckRollup: null };
    expect((await client.commitChecks(TOKEN, repository, MERGED)).state).toBe("none");
    expect(sent().map(({ query, variables }) => [query, variables])).toEqual([
      ...[1, 2, 3].map(() => [
        GITHUB_FACTORY_PULL_QUERY,
        { owner: "acme", name: "widgets", number: 12 },
      ]),
      ...[1, 2].map(() => [
        GITHUB_FACTORY_COMMIT_QUERY,
        { owner: "acme", name: "widgets", oid: MERGED },
      ]),
    ]);
  });

  it("names the first runs of a commit in the same read, with no other request", async () => {
    const { client, state, sent } = github();
    expect(GITHUB_FACTORY_COMMIT_QUERY).toContain(`contexts(first: ${GITHUB_COMMIT_CHECK_RUNS})`);
    const nodes = [
      { name: "build", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "lint", status: "COMPLETED", conclusion: "SKIPPED" },
      { name: "test", status: "COMPLETED", conclusion: "TIMED_OUT" },
      { name: "e2e", status: "IN_PROGRESS", conclusion: null },
      { context: "ci/legacy", state: "PENDING" },
      { context: "ci/deploy", state: "ERROR" },
      { context: "ci/docs", state: "SUCCESS" },
      // A node Code60 cannot read is left out rather than failing the read.
      {},
      { name: "x".repeat(GITHUB_COMMIT_CHECK_NAME + 10), status: "QUEUED" },
    ];
    state.commit = {
      oid: MERGED,
      statusCheckRollup: {
        contexts: { ...rollup({ SUCCESS: 2, FAILURE: 1, IN_PROGRESS: 2 }).contexts, nodes },
      },
    };
    const read = await client.commitChecks(TOKEN, repository, MERGED);
    expect(read.state).toBe("failure");
    expect(read.runs).toEqual([
      { name: "build", state: "passed" },
      { name: "lint", state: "passed" },
      { name: "test", state: "failed" },
      { name: "e2e", state: "running" },
      { name: "ci/legacy", state: "running" },
      { name: "ci/deploy", state: "failed" },
      { name: "ci/docs", state: "passed" },
      { name: "x".repeat(GITHUB_COMMIT_CHECK_NAME), state: "running" },
    ]);
    expect(sent()).toHaveLength(1);
    // More nodes than were asked for are not an answer Code60 uses.
    state.commit = {
      oid: MERGED,
      statusCheckRollup: {
        contexts: {
          ...PASSED.contexts,
          nodes: Array.from({ length: GITHUB_COMMIT_CHECK_RUNS + 1 }, () => nodes[0]),
        },
      },
    };
    await expect(client.commitChecks(TOKEN, repository, MERGED)).rejects.toMatchObject({
      problem: "invalid-response",
    });
  });

  it("reads which checks the base branch requires, and nothing when it cannot tell (KB-SUB-002)", async () => {
    expect(GITHUB_FACTORY_PULL_QUERY).toContain("isRequired(pullRequestNumber: $number)");
    expect(GITHUB_FACTORY_PULL_COUNTS_QUERY).not.toContain("isRequired");
    const read = async (statusCheckRollup: unknown) =>
      (await github({ statusCheckRollup }).client.factoryPull(TOKEN, repository, 12)).required;
    expect(
      await read(listed({ "build!": "SUCCESS", coverage: "FAILURE", lint: "TIMED_OUT" })),
    ).toEqual({
      state: "success",
      passed: true,
      optionalFailed: ["coverage", "lint"],
    });
    expect(await read(listed({ "build!": "FAILURE", coverage: "SUCCESS" }))).toEqual({
      state: "failure",
      passed: true,
      optionalFailed: [],
    });
    expect(await read(listed({ "build!": "IN_PROGRESS", coverage: "FAILURE" }))).toMatchObject({
      state: "pending",
      passed: false,
    });
    expect(await read(listed({ coverage: "FAILURE", lint: "SUCCESS" }))).toEqual({
      state: "none",
      passed: true,
      optionalFailed: ["coverage"],
    });
    // A commit status counts as a check run does.
    const statuses = {
      contexts: {
        totalCount: 2,
        checkRunCountsByState: [],
        statusContextCountsByState: [
          { state: "SUCCESS", count: 1 },
          { state: "ERROR", count: 1 },
        ],
        nodes: [
          { context: "ci/build", state: "SUCCESS", isRequired: true },
          { context: "ci/coverage", state: "ERROR", isRequired: false },
        ],
      },
    };
    expect(await read(statuses)).toEqual({
      state: "success",
      passed: true,
      optionalFailed: ["ci/coverage"],
    });
    // Not known: GitHub did not say for one check, listed fewer than it counted, listed one
    // Code60 cannot read, or its list and its counts disagree.
    const known = listed({ "build!": "SUCCESS", coverage: "FAILURE" });
    const [build, coverage] = known.contexts.nodes;
    for (const nodes of [
      undefined,
      null,
      [build],
      [build, { ...coverage, isRequired: null }],
      [build, { name: "coverage", status: "COMPLETED", conclusion: "FAILURE" }],
      [build, null],
      [build, { ...coverage, conclusion: "SUCCESS" }],
    ])
      expect(await read({ contexts: { ...known.contexts, nodes } })).toBeNull();
    expect(await read(null)).toBeNull();
  });

  it("reads the pull request without each check when GitHub will not answer with them", async () => {
    const { client, state, sent } = github({
      statusCheckRollup: rollup({ SUCCESS: 1, FAILURE: 1 }),
    });
    state.pull = () => json({ errors: [{ message: "Field 'isRequired' doesn't exist" }] });
    expect(await client.factoryPull(TOKEN, repository, 12)).toMatchObject({
      checks: { state: "failure", total: 2, failed: 1, pending: 0 },
      required: null,
    });
    expect(sent().map(({ query }) => query)).toEqual([
      GITHUB_FACTORY_PULL_QUERY,
      GITHUB_FACTORY_PULL_COUNTS_QUERY,
    ]);
    // One check GitHub could not answer for leaves the rest of the read usable.
    const partial = github({
      statusCheckRollup: {
        contexts: { ...rollup({ SUCCESS: 1, FAILURE: 1 }).contexts, nodes: [null, null] },
      },
    });
    partial.state.pull = () =>
      json({
        data: { repository: { pullRequest: partial.pull } },
        errors: [
          {
            type: "FORBIDDEN",
            path: ["repository", "pullRequest", "statusCheckRollup", "contexts", "nodes", 0],
          },
        ],
      });
    expect(await partial.client.factoryPull(TOKEN, repository, 12)).toMatchObject({
      checks: { state: "failure" },
      required: null,
    });
    expect(partial.sent()).toHaveLength(1);
  });

  it("reports an answer it cannot use as a fixed problem", async () => {
    const { client, pull, state, fake } = github();
    pull.headRefOid = "not a commit";
    await expect(client.factoryPull(TOKEN, repository, 12)).rejects.toMatchObject({
      problem: "invalid-response",
    });
    // GitHub answered for another commit, or for something that is not a commit.
    state.commit = { oid: HEAD, statusCheckRollup: PASSED };
    await expect(client.commitChecks(TOKEN, repository, MERGED)).rejects.toMatchObject({
      problem: "invalid-response",
    });
    state.commit = null;
    await expect(client.commitChecks(TOKEN, repository, MERGED)).rejects.toMatchObject({
      problem: "invalid-response",
    });
    fake.state.routes["/graphql"] = () =>
      json({ data: { repository: null }, errors: [{ type: "NOT_FOUND" }] });
    await expect(client.factoryPull(TOKEN, repository, 12)).rejects.toMatchObject({
      problem: "not-found",
    });
    fake.state.offline = true;
    await expect(client.factoryPull(TOKEN, repository, 12)).rejects.toMatchObject({
      problem: "network",
      uncertain: false,
    });
  });

  it("queues once, and marks an answer it cannot read as uncertain", async () => {
    const { client, state, fake, sent } = github();
    await client.enqueue(TOKEN, "PR_kwDO1", HEAD);
    expect(sent()).toEqual([
      {
        path: "/graphql",
        method: "POST",
        query: GITHUB_FACTORY_ENQUEUE_MUTATION,
        variables: { pull: "PR_kwDO1", head: HEAD },
      },
    ]);
    // GitHub says no: the head moved, or the branch has no queue.
    state.enqueue = () => json({ data: null, errors: [{ type: "UNPROCESSABLE" }] });
    await expect(client.enqueue(TOKEN, "PR_kwDO1", HEAD)).rejects.toMatchObject({
      problem: "conflict",
      uncertain: false,
    });
    state.enqueue = () => json({ data: { enqueuePullRequest: null } });
    await expect(client.enqueue(TOKEN, "PR_kwDO1", HEAD)).rejects.toMatchObject({
      uncertain: true,
    });
    state.enqueue = () => new Response("<html>", { status: 200 });
    await expect(client.enqueue(TOKEN, "PR_kwDO1", HEAD)).rejects.toMatchObject({
      uncertain: true,
    });
    fake.state.offline = true;
    await expect(client.enqueue(TOKEN, "PR_kwDO1", HEAD)).rejects.toMatchObject({
      uncertain: true,
    });
    // Five asks, five requests: nothing was sent again.
    expect(fake.requests).toHaveLength(5);
  });
});

describe("the Factory's merge", () => {
  const merge = { number: 12, head: HEAD, method: "squash", requireChecks: true } as const;

  it("merges the approved commit once, naming it so GitHub refuses a head that moved", async () => {
    const { service, changes } = github();
    expect(await service.factoryMerge("/repo", merge)).toEqual({
      done: true,
      problem: null,
      uncertain: false,
      queued: false,
    });
    expect(
      changes().map((request) => [
        request.method,
        request.url.pathname,
        JSON.parse(request.body ?? "{}"),
      ]),
    ).toEqual([
      ["PUT", "/repos/acme/widgets/pulls/12/merge", { merge_method: "squash", sha: HEAD }],
    ]);
  });

  it("sends nothing unless the pull request is the Factory's, open, at the commit and green", async () => {
    for (const [overrides, reason, input] of [
      [{ headRefName: "feature" }, "This pull request is not one the Factory opened.", merge],
      [
        { headRefName: "code60/workflow-01900000-0000-4000-8000-000000000001" },
        "This pull request is not one the Factory opened.",
        merge,
      ],
      [{ state: "CLOSED" }, "The pull request is not open.", merge],
      [{ state: "MERGED" }, "The pull request is not open.", merge],
      [
        { headRefOid: "c".repeat(40) },
        "The pull request changed after the reviewer approved it.",
        merge,
      ],
      [
        { statusCheckRollup: rollup({ SUCCESS: 3, FAILURE: 1 }) },
        "Not every check on the approved commit has passed.",
        merge,
      ],
      [
        { statusCheckRollup: rollup({ SUCCESS: 3, QUEUED: 1 }) },
        "Not every check on the approved commit has passed.",
        merge,
      ],
      [{ statusCheckRollup: null }, "Not every check on the approved commit has passed.", merge],
      // A person may save that no check is needed, never that a failed one is fine.
      [
        { statusCheckRollup: rollup({ FAILURE: 1 }) },
        "Not every check on the approved commit has passed.",
        { ...merge, requireChecks: false },
      ],
    ] as const) {
      const { service, changes } = github(overrides);
      expect(await service.factoryMerge("/repo", input)).toEqual({
        done: false,
        problem: "conflict",
        uncertain: false,
        queued: false,
        reason,
      });
      expect(changes()).toEqual([]);
    }
    // Only a check the base branch requires stops the merge; without that knowledge every one does.
    for (const [statusCheckRollup, input, sends] of [
      [listed({ "build!": "SUCCESS", coverage: "FAILURE" }), merge, true],
      [listed({ "build!": "SUCCESS", coverage: "IN_PROGRESS" }), merge, true],
      [listed({ "build!": "FAILURE", coverage: "SUCCESS" }), merge, false],
      [listed({ "build!": "IN_PROGRESS", coverage: "SUCCESS" }), merge, false],
      // None is required: a check that passed is the one a merge needs.
      [listed({ coverage: "FAILURE", lint: "SUCCESS" }), merge, true],
      [listed({ coverage: "FAILURE" }), merge, false],
      [listed({ coverage: "FAILURE" }), { ...merge, requireChecks: false }, true],
      [rollup({ SUCCESS: 1, FAILURE: 1 }), merge, false],
    ] as const) {
      const { service, changes } = github({ statusCheckRollup });
      expect((await service.factoryMerge("/repo", input)).done).toBe(sends);
      expect(changes()).toHaveLength(sends ? 1 : 0);
    }
    const none = github({ statusCheckRollup: null });
    expect(
      await none.service.factoryMerge("/repo", { ...merge, requireChecks: false }),
    ).toMatchObject({ done: true });
    expect(none.changes()).toHaveLength(1);
  });

  it("reports a refusal by GitHub, and no answer as uncertain, without asking again", async () => {
    const { service, fake, changes } = github();
    // Branch protection that wants a person's review answers 405; Code60 never works around it.
    fake.state.routes["/repos/acme/widgets/pulls/12/merge"] = () =>
      json({ message: "At least 1 approving review is required" }, 405);
    expect(await service.factoryMerge("/repo", merge)).toMatchObject({
      done: false,
      uncertain: false,
      queued: false,
    });
    fake.state.routes["/repos/acme/widgets/pulls/12/merge"] = () => {
      throw new Error("socket hang up");
    };
    expect(await service.factoryMerge("/repo", merge)).toMatchObject({
      done: false,
      uncertain: true,
    });
    expect(changes()).toHaveLength(2);
  });

  it("adds the pull request to the merge queue where the base branch has one", async () => {
    const { service, state, changes, sent } = github({ isMergeQueueEnabled: true });
    expect(await service.factoryMerge("/repo", merge)).toEqual({
      done: true,
      problem: null,
      uncertain: false,
      queued: true,
    });
    expect(changes()).toHaveLength(1);
    expect(sent().at(-1)).toMatchObject({
      query: GITHUB_FACTORY_ENQUEUE_MUTATION,
      variables: { pull: "PR_kwDO1", head: HEAD },
    });
    state.enqueue = () => json({ data: null, errors: [{ type: "UNPROCESSABLE" }] });
    expect(await service.factoryMerge("/repo", merge)).toEqual({
      done: false,
      problem: "conflict",
      uncertain: false,
      queued: true,
    });
    state.enqueue = () => json({ data: {} });
    expect(await service.factoryMerge("/repo", merge)).toMatchObject({
      done: false,
      uncertain: true,
      queued: true,
    });
    // The queue was asked three times by three merges, and the REST merge never.
    expect(changes().map((request) => request.url.pathname)).toEqual([
      "/graphql",
      "/graphql",
      "/graphql",
    ]);
  });

  it("reads the pull request and a commit's checks for the open project", async () => {
    const { service } = github();
    expect(await service.factoryPull("/repo", 12)).toMatchObject({ state: "open", head: HEAD });
    expect(await service.factoryCommitChecks("/repo", MERGED)).toMatchObject({ state: "success" });
  });
});
