import { describe, expect, it } from "vitest";
import { GithubService } from "../src/application/github.js";
import {
  GITHUB_ENQUEUE_MUTATION,
  GITHUB_OVERVIEW_QUERY,
  GITHUB_PULL_REMARKS_QUERY,
  GITHUB_PULL_STATE_COUNTS_QUERY,
  GITHUB_PULL_STATE_QUERY,
  GITHUB_PULL_STATUS_QUERY,
  GITHUB_PULL_STATUSES_QUERY,
  octokitGithub,
} from "../src/application/github-octokit.js";
import { GITHUB_COMMIT_CHECK_NAME } from "../src/contracts/index.js";
import { fakeGithub, json, readOnlyRequest, signedInKeychain } from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const TOKEN = syntheticSecret("github", "sign-in", "client", "fixture");
const HEAD = "a".repeat(40);
const MERGED = "b".repeat(40);
const BRANCH = "code60/run-01900000-0000-4000-8000-000000000001";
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

/** A fake GitHub that answers Code60's fixed documents from `pull`, changed in place. */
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
  const state: { enqueue: () => Response; pull: () => Response } = {
    pull: () => json({ data: { repository: { pullRequest: pull } } }),
    enqueue: () => json({ data: { enqueuePullRequest: { mergeQueueEntry: { id: "MQE_1" } } } }),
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
    if (query === GITHUB_PULL_STATE_QUERY || query === GITHUB_PULL_REMARKS_QUERY)
      return state.pull();
    if (query === GITHUB_PULL_STATE_COUNTS_QUERY)
      return json({ data: { repository: { pullRequest: pull } } });
    if (query === GITHUB_ENQUEUE_MUTATION) return state.enqueue();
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

describe("the fixed GraphQL documents of pull requests", () => {
  it("holds exactly one mutation, which names the head commit GitHub must still see", () => {
    for (const query of [
      GITHUB_OVERVIEW_QUERY,
      GITHUB_PULL_STATE_QUERY,
      GITHUB_PULL_STATE_COUNTS_QUERY,
      GITHUB_PULL_REMARKS_QUERY,
      GITHUB_PULL_STATUS_QUERY,
      GITHUB_PULL_STATUSES_QUERY,
    ]) {
      expect(query.trimStart().startsWith("query ")).toBe(true);
      expect(query).not.toMatch(/\bmutation\b/);
    }
    expect(GITHUB_ENQUEUE_MUTATION.match(/\bmutation\b/g)).toHaveLength(1);
    expect(GITHUB_ENQUEUE_MUTATION).toContain(
      "enqueuePullRequest(input: {pullRequestId: $pull, expectedHeadOid: $head})",
    );
    // Nothing that could skip the queue's or the branch's protection.
    expect(GITHUB_ENQUEUE_MUTATION).not.toMatch(/jump|bypass|admin/i);
  });

  it("reads whether the head still merges into the base branch", async () => {
    expect(GITHUB_PULL_STATE_QUERY).toMatch(/\bmergeable\b[\s\S]*\bmergeStateStatus\b/);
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
      expect((await client.pullState(TOKEN, repository, 12)).mergeable).toBe(read);
    }
  });

  it("reads comments and submitted reviews in the order they were written", async () => {
    const written = { url: "https://github.com/x", viewerDidAuthor: false };
    const { service, state } = github();
    const comments = {
      nodes: [
        {
          ...{ ...written, id: "C1", createdAt: "2026-12-21T10:05:00Z", body: "x".repeat(5_000) },
          author: { __typename: "Bot", login: "ci" },
        },
      ],
    };
    const review = { ...written, body: "", author: null, comments: { nodes: [] } };
    const reviews = {
      nodes: [
        {
          ...{ ...review, id: "R1", submittedAt: "2026-12-21T10:00:00Z" },
          ...{ state: "CHANGES_REQUESTED", viewerDidAuthor: true },
          comments: { nodes: [{ path: "a.ts", line: null, body: "Rename" }] },
        },
        { ...review, id: "R2", submittedAt: null, state: "PENDING" },
        { ...review, id: "R3", submittedAt: "2026-12-21T10:09:00Z", state: "NEW_STATE" },
      ],
    };
    state.pull = () => json({ data: { repository: { pullRequest: { comments, reviews } } } });
    expect(await service.pullRemarks("/repo", 12)).toEqual([
      {
        ...{ id: "R1", kind: "review", at: "2026-12-21T10:00:00Z", author: null, bot: false },
        ...{ own: true, url: written.url, text: "", verdict: "changes_requested" },
        lines: [{ path: "a.ts", line: null, text: "Rename" }],
      },
      {
        ...{ id: "C1", kind: "comment", at: "2026-12-21T10:05:00Z", author: "ci", bot: true },
        ...{ own: false, url: written.url, text: "x".repeat(4_000) },
      },
      expect.objectContaining({ id: "R3", verdict: "commented", lines: [] }),
    ]);
    state.pull = () => json({ data: { repository: { pullRequest: null } } });
    await expect(service.pullRemarks("/repo", 12)).rejects.toMatchObject({
      problem: "invalid-response",
    });
  });

  it("reads one pull request", async () => {
    const { client, pull, sent } = github({
      isMergeQueueEnabled: true,
      statusCheckRollup: rollup({ SUCCESS: 1, IN_PROGRESS: 1 }),
    });
    expect(await client.pullState(TOKEN, repository, 12)).toEqual({
      id: "PR_kwDO1",
      state: "open",
      head: HEAD,
      branch: BRANCH,
      base: "main",
      queue: true,
      inQueue: false,
      mergeCommit: null,
      mergedAt: null,
      mergeable: "yes",
      checks: { state: "pending", total: 2, failed: 0, pending: 1 },
      // The checks were not listed one by one, so which are required is not known.
      required: null,
    });
    const mergedAt = "2026-12-23T10:00:00Z";
    Object.assign(pull, { state: "MERGED", mergeCommit: { oid: MERGED }, mergedAt });
    expect(await client.pullState(TOKEN, repository, 12)).toMatchObject({
      state: "merged",
      mergeCommit: MERGED,
      mergedAt,
    });
    pull.state = "CLOSED";
    expect((await client.pullState(TOKEN, repository, 12)).state).toBe("closed");
    expect(sent().map(({ query, variables }) => [query, variables])).toEqual([
      ...[1, 2, 3].map(() => [
        GITHUB_PULL_STATE_QUERY,
        { owner: "acme", name: "widgets", number: 12 },
      ]),
    ]);
  });

  it("reads which checks the base branch requires, and nothing when it cannot tell", async () => {
    expect(GITHUB_PULL_STATE_QUERY).toContain("isRequired(pullRequestNumber: $number)");
    expect(GITHUB_PULL_STATE_COUNTS_QUERY).not.toContain("isRequired");
    const read = async (statusCheckRollup: unknown) =>
      (await github({ statusCheckRollup }).client.pullState(TOKEN, repository, 12)).required;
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
    // A name is cut to its limit, so a long one cannot fill what an agent reads.
    const long = "x".repeat(GITHUB_COMMIT_CHECK_NAME);
    expect(await read(listed({ [`${long}yyy`]: "FAILURE" }))).toMatchObject({
      optionalFailed: [long],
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
    expect(await client.pullState(TOKEN, repository, 12)).toMatchObject({
      checks: { state: "failure", total: 2, failed: 1, pending: 0 },
      required: null,
    });
    expect(sent().map(({ query }) => query)).toEqual([
      GITHUB_PULL_STATE_QUERY,
      GITHUB_PULL_STATE_COUNTS_QUERY,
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
    expect(await partial.client.pullState(TOKEN, repository, 12)).toMatchObject({
      checks: { state: "failure" },
      required: null,
    });
    expect(partial.sent()).toHaveLength(1);
  });

  it("reports an answer it cannot use as a fixed problem", async () => {
    const { client, pull, fake } = github();
    pull.headRefOid = "not a commit";
    await expect(client.pullState(TOKEN, repository, 12)).rejects.toMatchObject({
      problem: "invalid-response",
    });
    fake.state.routes["/graphql"] = () =>
      json({ data: { repository: null }, errors: [{ type: "NOT_FOUND" }] });
    await expect(client.pullState(TOKEN, repository, 12)).rejects.toMatchObject({
      problem: "not-found",
    });
    fake.state.offline = true;
    await expect(client.pullState(TOKEN, repository, 12)).rejects.toMatchObject({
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
        query: GITHUB_ENQUEUE_MUTATION,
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

describe("a pull request's merge", () => {
  const merge = { number: 12, head: HEAD, method: "squash" } as const;

  it("merges the given commit once, naming it so GitHub refuses a head that moved", async () => {
    const { service, changes } = github();
    expect(await service.mergePull("/repo", merge)).toEqual({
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

  it("leaves whether the checks allow a merge to GitHub's branch rules", async () => {
    for (const statusCheckRollup of [
      null,
      rollup({ FAILURE: 1 }),
      listed({ "build!": "FAILURE" }),
    ]) {
      const { service, changes } = github({ statusCheckRollup });
      expect(await service.mergePull("/repo", merge)).toMatchObject({ done: true, queued: false });
      expect(changes()).toHaveLength(1);
    }
  });

  it("reports a refusal by GitHub, and no answer as uncertain, without asking again", async () => {
    const { service, fake, changes } = github();
    // Branch protection that wants a person's review answers 405; Code60 never works around it.
    fake.state.routes["/repos/acme/widgets/pulls/12/merge"] = () =>
      json({ message: "At least 1 approving review is required" }, 405);
    expect(await service.mergePull("/repo", merge)).toMatchObject({
      done: false,
      uncertain: false,
      queued: false,
    });
    fake.state.routes["/repos/acme/widgets/pulls/12/merge"] = () => {
      throw new Error("socket hang up");
    };
    expect(await service.mergePull("/repo", merge)).toMatchObject({
      done: false,
      uncertain: true,
    });
    expect(changes()).toHaveLength(2);
  });

  it("adds the pull request to the merge queue where the base branch has one", async () => {
    const { service, state, changes, sent } = github({ isMergeQueueEnabled: true });
    expect(await service.mergePull("/repo", merge)).toEqual({
      done: true,
      problem: null,
      uncertain: false,
      queued: true,
    });
    expect(changes()).toHaveLength(1);
    expect(sent().at(-1)).toMatchObject({
      query: GITHUB_ENQUEUE_MUTATION,
      variables: { pull: "PR_kwDO1", head: HEAD },
    });
    state.enqueue = () => json({ data: null, errors: [{ type: "UNPROCESSABLE" }] });
    expect(await service.mergePull("/repo", merge)).toEqual({
      done: false,
      problem: "conflict",
      uncertain: false,
      queued: true,
    });
    state.enqueue = () => json({ data: {} });
    expect(await service.mergePull("/repo", merge)).toMatchObject({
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

  it("reads the pull request of the project's own repository", async () => {
    const { service } = github();
    expect(await service.pullState("/repo", 12)).toMatchObject({ state: "open", head: HEAD });
  });
});
