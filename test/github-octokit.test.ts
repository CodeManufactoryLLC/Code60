import { describe, expect, it } from "vitest";
import { GITHUB_OVERVIEW_QUERY, octokitGithub } from "../src/application/github-octokit.js";
import { GithubError, parseGithubRemote, summarizeChecks } from "../src/application/github-port.js";
import { GITHUB_REST_API_VERSION } from "../src/bridge/index.js";
import { USER_ERROR_TEXT_BYTES } from "../src/platform/index.js";
import { fakeGithub, issueFixture, json, pullFixture } from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const TOKEN = syntheticSecret("github", "pat", "client", "fixture");
const repository = { owner: "acme", name: "widgets" };

describe("parseGithubRemote", () => {
  it("accepts github.com remotes in every transport and drops embedded credentials", () => {
    for (const url of [
      "https://github.com/acme/widgets.git",
      "https://github.com/acme/widgets",
      "https://github.com/acme/widgets/",
      `https://user:${TOKEN}@github.com/acme/widgets.git`,
      "git@github.com:acme/widgets.git",
      "ssh://git@github.com/acme/widgets.git",
      "ssh://git@github.com:22/acme/widgets",
      " HTTPS://GitHub.com/acme/widgets.git\n",
    ])
      expect(parseGithubRemote(url), url).toEqual(repository);
  });

  it("rejects other hosts, extra path segments and unsafe names", () => {
    for (const url of [
      "",
      "https://gitlab.com/acme/widgets.git",
      "https://github.com.evil.example/acme/widgets.git",
      "https://evil.example/github.com/acme/widgets",
      "https://github.com/acme/widgets/extra",
      "https://github.com/acme",
      "https://github.com/acme/..",
      "https://github.com/-acme/widgets",
      "https://github.com/acme/wid gets",
      "https://github.com/acme/widgets?x=1",
      "/local/path/acme/widgets",
    ])
      expect(parseGithubRemote(url), url).toBeNull();
  });
});

describe("summarizeChecks", () => {
  const run = (status: string, conclusion: string | null) => ({ name: "ci", status, conclusion });
  it("reports failure before pending before success, and none without runs", () => {
    expect(summarizeChecks([], 0)).toEqual({ state: "none", total: 0, failed: 0, pending: 0 });
    expect(
      summarizeChecks([run("completed", "success"), run("completed", "skipped")], 2).state,
    ).toBe("success");
    expect(summarizeChecks([run("completed", "success"), run("queued", null)], 2)).toEqual({
      state: "pending",
      total: 2,
      failed: 0,
      pending: 1,
    });
    expect(summarizeChecks([run("in_progress", null), run("completed", "timed_out")], 2)).toEqual({
      state: "failure",
      total: 2,
      failed: 1,
      pending: 1,
    });
  });
});

describe("octokitGithub", () => {
  it("sends only authenticated GET requests to the fixed API origin", async () => {
    const github = fakeGithub(TOKEN, {
      "/user": () => json({ login: "octo", name: "Octo Cat", id: 1 }),
      "/repos/acme/widgets/pulls": () => json([pullFixture(7)]),
      "/repos/acme/widgets/pulls/7": () => json(pullFixture(7, { body: "x".repeat(9000) })),
      "/repos/acme/widgets/issues": () =>
        json([issueFixture(3), issueFixture(7, { pull_request: {} })]),
      "/repos/acme/widgets/issues/3": () => json(issueFixture(3, { body: null, user: null })),
      "/repos/acme/widgets/commits/feature/a%20b/check-runs": () => json({ message: "no" }, 404),
      "/repos/acme/widgets/commits/feature/x/check-runs": () =>
        json({
          total_count: 2,
          check_runs: [
            { name: "build", status: "completed", conclusion: "success", html_url: "ignored" },
            { name: "test", status: "completed", conclusion: "failure" },
          ],
        }),
    });
    const client = octokitGithub(github.network);
    expect(await client.account(TOKEN)).toEqual({
      login: "octo",
      name: "Octo Cat",
      expiresAt: null,
    });
    expect(await client.pullRequests(TOKEN, repository)).toEqual([
      {
        number: 7,
        title: "Pull 7",
        author: "octo",
        draft: false,
        branch: "feature-7",
        base: "main",
        updatedAt: "2026-11-05T15:00:00Z",
        checks: null,
        head: "sha7",
      },
    ]);
    const detail = await client.pullRequest(TOKEN, repository, 7);
    expect(detail.body).toHaveLength(8000);
    expect(detail.bodyTruncated).toBe(true);
    // Pull requests listed as issues are left out.
    expect(await client.issues(TOKEN, repository)).toEqual([
      {
        number: 3,
        title: "Issue 3",
        author: "octo",
        labels: ["bug", "help"],
        comments: 2,
        updatedAt: "2026-11-04T15:00:00Z",
      },
    ]);
    expect(await client.issue(TOKEN, repository, 3)).toMatchObject({
      author: null,
      body: "",
      bodyTruncated: false,
    });
    expect(await client.checkRuns(TOKEN, repository, "feature/x")).toEqual({
      summary: { state: "failure", total: 2, failed: 1, pending: 0 },
      runs: [
        { name: "build", status: "completed", conclusion: "success" },
        { name: "test", status: "completed", conclusion: "failure" },
      ],
    });
    // Each segment of a branch name is encoded and its slashes are kept.
    const missing = await client
      .checkRuns(TOKEN, repository, "feature/a b")
      .catch((cause: unknown) => cause);
    expect((missing as GithubError).problem).toBe("not-found");
    expect(github.requests.length).toBe(7);
    for (const request of github.requests) {
      expect(request.method).toBe("GET");
      expect(request.url.origin).toBe("https://api.github.com");
      expect(request.authorization).toBe(`Bearer ${TOKEN}`);
      expect(request.headers.get("user-agent")).toBe("Code60");
      expect(request.headers.get("accept")).toBe("application/vnd.github+json");
      expect(request.headers.get("x-github-api-version")).toBe(GITHUB_REST_API_VERSION);
    }
    expect(github.requests.map(({ url }) => `${url.pathname}${url.search}`)).toEqual([
      "/user",
      "/repos/acme/widgets/pulls?state=open&sort=updated&direction=desc&per_page=30",
      "/repos/acme/widgets/pulls/7",
      "/repos/acme/widgets/issues?state=open&sort=updated&direction=desc&per_page=100",
      "/repos/acme/widgets/issues/3",
      "/repos/acme/widgets/commits/feature/x/check-runs?per_page=100",
      "/repos/acme/widgets/commits/feature/a%20b/check-runs?per_page=100",
    ]);
  });

  it("reads a repository's default branch and the merge methods it allows", async () => {
    let body: Record<string, unknown> = {
      default_branch: "develop",
      allow_squash_merge: false,
      allow_merge_commit: true,
      allow_rebase_merge: true,
      description: "ignored",
    };
    const github = fakeGithub(TOKEN, { "/repos/acme/widgets": () => json(body) });
    const client = octokitGithub(github.network);
    expect(await client.repositoryDefaults(TOKEN, repository)).toEqual({
      defaultBranch: "develop",
      mergeMethods: ["merge", "rebase"],
    });
    // Without enough permission GitHub leaves the merge switches out.
    body = { default_branch: "master" };
    expect(await client.repositoryDefaults(TOKEN, repository)).toEqual({ defaultBranch: "master" });
    body = { default_branch: "" };
    const invalid = await client
      .repositoryDefaults(TOKEN, repository)
      .catch((cause: unknown) => cause);
    expect((invalid as GithubError).problem).toBe("invalid-response");
    expect(github.requests.map(({ method, url }) => `${method} ${url.pathname}`)).toEqual([
      "GET /repos/acme/widgets",
      "GET /repos/acme/widgets",
      "GET /repos/acme/widgets",
    ]);
  });

  it("classifies every failure shape GitHub emits as a fixed problem without response text", async () => {
    const cases: [Response | Error, string][] = [
      [json({ message: "Bad credentials SECRET-TEXT" }, 401), "unauthorized"],
      [json({ message: "Resource not accessible SECRET-TEXT" }, 403), "forbidden"],
      [json({ message: "limit" }, 403, { "x-ratelimit-remaining": "0" }), "rate-limited"],
      [json({ message: "slow down" }, 403, { "retry-after": "60" }), "rate-limited"],
      [json({ message: "limit" }, 429), "rate-limited"],
      [json({ message: "Not Found" }, 404), "not-found"],
      [json({ message: "Unprocessable" }, 422), "invalid-response"],
      [json({ message: "Server Error" }, 502), "network"],
      [new Response("<html>not json</html>", { status: 200 }), "invalid-response"],
      [json({ unexpected: true }), "invalid-response"],
      [new Error("Network redirect rejected"), "network"],
    ];
    for (const [answer, problem] of cases) {
      let calls = 0;
      const client = octokitGithub(async () => {
        calls++;
        if (answer instanceof Error) throw answer;
        return answer;
      });
      const error = await client.account(TOKEN).catch((cause: unknown) => cause);
      // Nothing is retried, not even after a rate limit or a server error.
      expect(calls, problem).toBe(1);
      expect(error, problem).toBeInstanceOf(GithubError);
      expect((error as GithubError).problem).toBe(problem);
      expect((error as GithubError).message).not.toContain("SECRET-TEXT");
      expect((error as GithubError).message).not.toContain(TOKEN);
    }
  });

  it("passes a caller's cancellation through instead of reporting a network problem", async () => {
    const abort = new AbortController();
    const client = octokitGithub(async (_input, init) => {
      abort.abort();
      throw init?.signal?.reason ?? new Error("aborted");
    });
    const error = await client.account(TOKEN, abort.signal).catch((cause: unknown) => cause);
    expect(error).not.toBeInstanceOf(GithubError);
  });
});

describe("octokitGithub overview", () => {
  const counts = (entries: Record<string, number>) =>
    Object.entries(entries).map(([state, count]) => ({ state, count }));
  const pull = (number: number, statusCheckRollup: unknown) => ({
    number,
    title: `Pull ${number}`,
    isDraft: number === 2,
    headRefName: `feature-${number}`,
    headRefOid: `${number}`.repeat(40),
    baseRefName: "main",
    updatedAt: "2026-11-05T15:00:00Z",
    author: number === 3 ? null : { login: "octo" },
    statusCheckRollup,
    url: "https://evil.example/ignored",
  });
  const contexts = (
    totalCount: number,
    runs: Record<string, number>,
    statuses: Record<string, number> = {},
  ) => ({
    contexts: {
      totalCount,
      checkRunCountsByState: counts(runs),
      statusContextCountsByState: counts(statuses),
    },
  });

  it("reads pull requests, check counts and issues in one fixed read-only query", async () => {
    const github = fakeGithub(TOKEN, {
      "/graphql": () =>
        json({
          data: {
            repository: {
              pullRequests: {
                nodes: [
                  pull(1, contexts(3, { SUCCESS: 1, SKIPPED: 1 }, { SUCCESS: 1 })),
                  pull(2, contexts(3, { SUCCESS: 1, IN_PROGRESS: 1 }, { EXPECTED: 1 })),
                  pull(3, contexts(4, { TIMED_OUT: 1, QUEUED: 1 }, { ERROR: 1, SUCCESS: 1 })),
                  pull(4, null),
                  pull(5, null),
                ],
              },
              issues: {
                nodes: [
                  {
                    number: 9,
                    title: "x".repeat(400),
                    updatedAt: "2026-11-04T15:00:00Z",
                    author: { login: "octo" },
                    labels: { nodes: [{ name: "bug" }, null, { name: "y".repeat(150) }] },
                    comments: { totalCount: 4 },
                  },
                ],
              },
            },
          },
          // The token cannot read pull request 5's checks; the rest of the read stands.
          errors: [
            {
              type: "FORBIDDEN",
              path: ["repository", "pullRequests", "nodes", 4, "statusCheckRollup"],
              message: "Resource not accessible SECRET-TEXT",
            },
          ],
        }),
    });
    const { pullRequests, issues } = await octokitGithub(github.network).overview(
      TOKEN,
      repository,
    );
    expect(pullRequests.map(({ number, checks }) => [number, checks])).toEqual([
      [1, { state: "success", total: 3, failed: 0, pending: 0 }],
      [2, { state: "pending", total: 3, failed: 0, pending: 2 }],
      [3, { state: "failure", total: 4, failed: 2, pending: 1 }],
      // No checks at all, and checks the token cannot read.
      [4, { state: "none", total: 0, failed: 0, pending: 0 }],
      [5, null],
    ]);
    expect(pullRequests[1]).toEqual({
      number: 2,
      title: "Pull 2",
      author: "octo",
      draft: true,
      branch: "feature-2",
      base: "main",
      updatedAt: "2026-11-05T15:00:00Z",
      head: "2".repeat(40),
      checks: { state: "pending", total: 3, failed: 0, pending: 2 },
    });
    expect(pullRequests[2]?.author).toBeNull();
    expect(issues).toEqual([
      {
        number: 9,
        title: "x".repeat(300),
        author: "octo",
        labels: ["bug", "y".repeat(100)],
        comments: 4,
        updatedAt: "2026-11-04T15:00:00Z",
      },
    ]);
    expect(JSON.stringify({ pullRequests, issues })).not.toContain("evil.example");
    const [request] = github.requests;
    expect(github.requests).toHaveLength(1);
    expect(request?.method).toBe("POST");
    expect(request?.url.href).toBe("https://api.github.com/graphql");
    expect(request?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.headers.get("x-github-api-version")).toBe(GITHUB_REST_API_VERSION);
    expect(JSON.parse(request?.body ?? "")).toEqual({
      query: GITHUB_OVERVIEW_QUERY,
      variables: { owner: "acme", name: "widgets", first: 30 },
    });
    expect(GITHUB_OVERVIEW_QUERY).not.toMatch(/\bmutation\b/);
  });

  it("reports GraphQL errors and malformed answers as fixed problems", async () => {
    const cases: [Response, string][] = [
      [json({ data: { repository: null }, errors: [{ type: "NOT_FOUND" }] }), "not-found"],
      [json({ data: null, errors: [{ type: "FORBIDDEN", path: ["repository"] }] }), "forbidden"],
      [json({ errors: [{ type: "RATE_LIMITED", message: "SECRET-TEXT" }] }), "rate-limited"],
      [json({ errors: [{ message: "Parse error SECRET-TEXT" }] }), "invalid-response"],
      [json({ data: { repository: { pullRequests: {} } } }), "invalid-response"],
      [json(null), "invalid-response"],
      [new Response("<html>not json</html>", { status: 200 }), "invalid-response"],
      [json({ message: "Bad credentials SECRET-TEXT" }, 401), "unauthorized"],
      [json({ message: "Server Error" }, 502), "network"],
    ];
    for (const [answer, expected] of cases) {
      const error = await octokitGithub(async () => answer.clone())
        .overview(TOKEN, repository)
        .catch((cause: unknown) => cause);
      expect(error, expected).toBeInstanceOf(GithubError);
      expect((error as GithubError).problem, expected).toBe(expected);
      expect((error as GithubError).message).not.toContain("SECRET-TEXT");
    }
  });
});

describe("octokitGithub merged pull requests", () => {
  it("keeps the merged ones of the recently updated closed pull requests, newest merge first", async () => {
    const at = (day: number) => `2026-11-${String(day).padStart(2, "0")}T15:00:00Z`;
    const closed = [
      // Closed without a merge: left out.
      pullFixture(1, { merged_at: null }),
      pullFixture(2, { merged_at: at(3), title: "x".repeat(400), user: null }),
      pullFixture(3, { merged_at: at(9) }),
      pullFixture(4),
      // Merged on the same day as 3: the higher number first.
      pullFixture(5, { merged_at: at(9) }),
      ...Array.from({ length: 30 }, (_, index) => pullFixture(100 + index, { merged_at: at(1) })),
    ];
    const github = fakeGithub(TOKEN, {
      "/repos/acme/widgets/pulls": ({ url }) =>
        url.searchParams.get("state") === "closed" ? json(closed) : json([]),
    });
    const merged = await octokitGithub(github.network).mergedPullRequests(TOKEN, repository);
    expect(merged).toHaveLength(20);
    expect(merged.slice(0, 3).map(({ number }) => number)).toEqual([5, 3, 2]);
    expect(merged[2]).toEqual({
      number: 2,
      title: "x".repeat(300),
      author: null,
      branch: "feature-2",
      base: "main",
      mergedAt: at(3),
    });
    expect(merged.slice(3).every(({ mergedAt }) => mergedAt === at(1))).toBe(true);
    expect(JSON.stringify(merged)).not.toContain("evil.example");
    // One read-only REST request for the closed pull requests, newest update first.
    const [request] = github.requests;
    expect(github.requests).toHaveLength(1);
    expect(request?.method).toBe("GET");
    expect(request?.url.pathname).toBe("/repos/acme/widgets/pulls");
    expect(Object.fromEntries(request?.url.searchParams ?? [])).toEqual({
      state: "closed",
      sort: "updated",
      direction: "desc",
      per_page: "100",
    });
  });

  it("reports a failed read as a fixed problem", async () => {
    const github = fakeGithub(TOKEN, {
      "/repos/acme/widgets/pulls": () => json([{ number: "not a pull request" }]),
    });
    const client = octokitGithub(github.network);
    for (const [target, problem] of [
      [repository, "invalid-response"],
      [{ owner: "acme", name: "missing" }, "not-found"],
    ] as const)
      expect(
        await client.mergedPullRequests(TOKEN, target).catch((cause: unknown) => cause),
      ).toMatchObject({ problem });
  });
});

describe("octokitGithub rate limits", () => {
  const NOW = 1_800_000_000_000;
  const limited = async (answer: Response) => {
    const error = await octokitGithub(
      async () => answer,
      () => NOW,
    )
      .account(TOKEN)
      .catch((cause: unknown) => cause);
    expect((error as GithubError).problem).toBe("rate-limited");
    return (error as GithubError).retryAt;
  };

  it("reads when GitHub accepts the token again from its rate-limit headers", async () => {
    expect(await limited(json({}, 429, { "retry-after": "30" }))).toBe(NOW + 30_000);
    const reset = String(NOW / 1000 + 600);
    expect(
      await limited(json({}, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset })),
    ).toBe(NOW + 600_000);
    // No reset time: wait a minute, as GitHub asks for secondary limits.
    expect(await limited(json({}, 429))).toBe(NOW + 60_000);
    // A reset time far away is capped at an hour.
    expect(await limited(json({}, 429, { "retry-after": "86400" }))).toBe(NOW + 3_600_000);
    const graphql = await octokitGithub(
      async () =>
        json({ errors: [{ type: "RATE_LIMITED" }] }, 200, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": reset,
        }),
      () => NOW,
    )
      .overview(TOKEN, repository)
      .catch((cause: unknown) => cause);
    expect((graphql as GithubError).retryAt).toBe(NOW + 600_000);
  });
});

describe("octokitGithub conditional requests", () => {
  it("answers an unchanged REST read from the 304 GitHub sends for its ETag", async () => {
    const other = syntheticSecret("github", "pat", "client", "other");
    let version = 1;
    const sent: (string | null)[] = [];
    const network: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      const etag = `W/"v${version}"`;
      sent.push(headers.get("if-none-match"));
      if (headers.get("if-none-match") === etag)
        return new Response(null, { status: 304, headers: { etag } });
      return json(issueFixture(3, { title: `Issue v${version}` }), 200, { etag });
    };
    const client = octokitGithub(network);
    expect((await client.issue(TOKEN, repository, 3)).title).toBe("Issue v1");
    expect((await client.issue(TOKEN, repository, 3)).title).toBe("Issue v1");
    version = 2;
    expect((await client.issue(TOKEN, repository, 3)).title).toBe("Issue v2");
    expect(sent).toEqual([null, 'W/"v1"', 'W/"v1"']);
    // Another token never sends this token's ETag.
    await client.issue(other, repository, 3);
    expect(sent.at(-1)).toBeNull();
    // Forgotten when the token changes: the next read asks without an ETag.
    client.forget();
    await client.issue(TOKEN, repository, 3);
    expect(sent.at(-1)).toBeNull();
    // A 304 without a remembered answer is not mistaken for one.
    const stray = octokitGithub(async () => new Response(null, { status: 304 }));
    const error = await stray.issue(TOKEN, repository, 3).catch((cause: unknown) => cause);
    expect((error as GithubError).problem).toBe("invalid-response");
  });
});

describe("octokitGithub writes", () => {
  const HEAD = "a".repeat(40);
  const record = (answer: (path: string, method: string) => Response) => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    const network: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      sent.push({
        method,
        path: `${url.pathname}${url.search}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
      return answer(url.pathname, method);
    };
    return { sent, client: octokitGithub(network) };
  };

  it("sends each allowed change once, to the fixed endpoint for it", async () => {
    const { sent, client } = record((path, method) => {
      if (path.endsWith("/merge")) return json({ merged: true, sha: "x" });
      if (method === "PATCH") return json({ state: "closed", number: 7 });
      if (path.endsWith("/comments")) return json({ id: 1 }, 201);
      return json({}, 404);
    });
    expect(
      await client.write(TOKEN, repository, {
        action: "comment",
        target: "pull",
        number: 7,
        body: "Looks good",
      }),
    ).toEqual({});
    await client.write(TOKEN, repository, {
      action: "merge",
      number: 7,
      method: "squash",
      head: HEAD,
    });
    await client.write(TOKEN, repository, {
      action: "set-state",
      target: "issue",
      number: 7,
      state: "closed",
    });
    await client.write(TOKEN, repository, {
      action: "set-state",
      target: "pull",
      number: 7,
      state: "closed",
    });
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/repos/acme/widgets/issues/7/comments",
        body: { body: "Looks good" },
      },
      {
        method: "PUT",
        path: "/repos/acme/widgets/pulls/7/merge",
        body: { merge_method: "squash", sha: HEAD },
      },
      { method: "PATCH", path: "/repos/acme/widgets/issues/7", body: { state: "closed" } },
      { method: "PATCH", path: "/repos/acme/widgets/pulls/7", body: { state: "closed" } },
    ]);
  });

  it("reruns only the failed GitHub Actions runs of the commit that was shown", async () => {
    const { sent, client } = record((path) =>
      path.endsWith("/actions/runs")
        ? json({
            total_count: 4,
            workflow_runs: [
              { id: 11, head_sha: HEAD, conclusion: "failure" },
              { id: 12, head_sha: HEAD, conclusion: "success" },
              { id: 13, head_sha: HEAD, conclusion: "timed_out" },
              { id: 14, head_sha: "b".repeat(40), conclusion: "failure" },
              { id: 15, head_sha: HEAD, conclusion: null },
            ],
          })
        : new Response(null, { status: 201 }),
    );
    expect(
      await client.write(TOKEN, repository, { action: "rerun-failed", number: 7, head: HEAD }),
    ).toEqual({ rerun: 2 });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET /repos/acme/widgets/actions/runs?head_sha=${HEAD}&per_page=100`,
      "POST /repos/acme/widgets/actions/runs/11/rerun-failed-jobs",
      "POST /repos/acme/widgets/actions/runs/13/rerun-failed-jobs",
    ]);
  });

  it("reports refusals as conflicts and never sends a failed change again", async () => {
    const merge = { action: "merge", number: 7, method: "merge", head: HEAD } as const;
    const cases: [Response | Error, string, boolean][] = [
      [json({ message: "Pull Request is not mergeable SECRET-TEXT" }, 405), "conflict", false],
      [json({ message: "Head branch was modified" }, 409), "conflict", false],
      [json({ message: "Merge commits are not allowed" }, 422), "conflict", false],
      [json({ merged: false }), "conflict", false],
      [json({ message: "Not Found" }, 404), "not-found", false],
      [json({ message: "Resource not accessible" }, 403), "forbidden", false],
      [json({}, 429, { "retry-after": "10" }), "rate-limited", false],
      // No answer, or a server error: the merge may have happened.
      [json({ message: "Server Error" }, 502), "network", true],
      [new Error("Network request failed or outcome is uncertain"), "network", true],
      [json({ unexpected: true }), "invalid-response", false],
    ];
    for (const [answer, expected, uncertain] of cases) {
      let calls = 0;
      const client = octokitGithub(async () => {
        calls++;
        if (answer instanceof Error) throw answer;
        return answer.clone();
      });
      const error = await client.write(TOKEN, repository, merge).catch((cause: unknown) => cause);
      expect(calls, expected).toBe(1);
      expect((error as GithubError).problem, expected).toBe(expected);
      expect((error as GithubError).uncertain, expected).toBe(uncertain);
      expect((error as GithubError).message).not.toContain("SECRET-TEXT");
    }
    // A state change GitHub did not make is not reported as done.
    const unchanged = await octokitGithub(async () => json({ state: "open" }))
      .write(TOKEN, repository, {
        action: "set-state",
        target: "issue",
        number: 7,
        state: "closed",
      })
      .catch((cause: unknown) => cause);
    expect((unchanged as GithubError).problem).toBe("conflict");
  });

  it("keeps GitHub's own words, redacted and bounded, beside the fixed message (SEC-4.5.8)", async () => {
    const merge = { action: "merge", number: 7, method: "merge", head: HEAD } as const;
    const leaked = ["ghs", "Ab9x".repeat(9)].join("_");
    const answer = json(
      {
        message: `Validation Failed: token ${leaked} rejected`,
        errors: [
          { resource: "PullRequest", field: "base", code: "invalid" },
          { message: 'Required status check "ci" is expected.' },
        ],
        documentation_url: "https://docs.github.com/rest",
      },
      422,
    );
    const error = await octokitGithub(async () => answer.clone())
      .write(TOKEN, repository, merge)
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(GithubError);
    const failure = error as GithubError;
    expect(failure.problem).toBe("conflict");
    // The message, which agent tools and logs get, stays fixed.
    expect(failure.message).toBe("GitHub refused this change in the item's current state.");
    expect(failure.detail).toContain("Validation Failed");
    expect(failure.detail).toContain("PullRequest base invalid");
    expect(failure.detail).toContain('Required status check "ci" is expected.');
    expect(failure.detail).not.toContain(leaked);
    const long = await octokitGithub(async () => json({ message: "x".repeat(10_000) }, 404))
      .write(TOKEN, repository, merge)
      .catch((cause: unknown) => cause as GithubError);
    expect(Buffer.byteLength((long as GithubError).detail ?? "")).toBeLessThanOrEqual(
      USER_ERROR_TEXT_BYTES,
    );
    // A failure with no answer from GitHub has no words of GitHub's to show.
    const silent = await octokitGithub(async () => {
      throw new Error("socket hang up");
    })
      .write(TOKEN, repository, merge)
      .catch((cause: unknown) => cause as GithubError);
    expect((silent as GithubError).detail).toBeUndefined();
  });
});

describe("octokitGithub opens a Factory pull request", () => {
  const pull = {
    head: "code60/factory-01900000-0000-4000-8000-000000000001",
    base: "main",
    title: "Inbox alerts",
    body: "## Intent",
  };

  it("sends one fixed request and returns the number", async () => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    const client = octokitGithub(async (input, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
      sent.push({
        method: init?.method ?? "GET",
        path: new URL(String(input)).pathname,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return json({ number: 12, html_url: "https://example.com/SECRET-TEXT" }, 201);
    });
    expect(await client.openPullRequest(TOKEN, repository, pull)).toEqual({ number: 12 });
    expect(sent).toEqual([{ method: "POST", path: "/repos/acme/widgets/pulls", body: pull }]);
  });

  it("never sends it again, and marks an outcome nobody knows", async () => {
    const cases: [Response | Error, string, boolean][] = [
      [json({ message: "A pull request already exists SECRET-TEXT" }, 422), "conflict", false],
      [json({ message: "Not Found" }, 404), "not-found", false],
      [json({ message: "Server Error" }, 502), "network", true],
      [new Error("Network request failed"), "network", true],
      // GitHub accepted something, but did not say which pull request.
      [json({ unexpected: true }, 201), "invalid-response", true],
    ];
    for (const [answer, expected, uncertain] of cases) {
      let calls = 0;
      const client = octokitGithub(async () => {
        calls++;
        if (answer instanceof Error) throw answer;
        return answer.clone();
      });
      const error = await client
        .openPullRequest(TOKEN, repository, pull)
        .catch((cause: unknown) => cause);
      expect(calls, expected).toBe(1);
      expect((error as GithubError).problem, expected).toBe(expected);
      expect((error as GithubError).uncertain, expected).toBe(uncertain);
      expect((error as GithubError).message).not.toContain("SECRET-TEXT");
    }
  });
});

describe("token expiry", () => {
  const read = async (headers: Record<string, string>) => {
    const github = fakeGithub(TOKEN, {
      "/user": () => json({ login: "octo", name: null }, 200, headers),
    });
    return (await octokitGithub(github.network).account(TOKEN)).expiresAt;
  };

  it("reads when GitHub says the token expires, in UTC or with an offset", async () => {
    expect(
      await read({ "github-authentication-token-expiration": "2026-12-31 23:59:59 UTC" }),
    ).toBe("2026-12-31T23:59:59.000Z");
    expect(
      await read({ "github-authentication-token-expiration": "2027-01-01 00:59:59 +0100" }),
    ).toBe("2026-12-31T23:59:59.000Z");
  });

  it("reports no expiry when the header is absent or in another shape", async () => {
    expect(await read({})).toBeNull();
    for (const value of ["tomorrow", "2026-12-31", "2026-13-45 99:99:99 UTC", "x".repeat(50)])
      expect(await read({ "github-authentication-token-expiration": value }), value).toBeNull();
  });
});

describe("octokitGithub sets the Factory's stage label (KB-SUB-002)", () => {
  type Sent = { method: string; path: string; body: unknown };
  const network = (answer: (sent: Sent) => Response | Error) => {
    const sent: Sent[] = [];
    const client = octokitGithub(async (input, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
      const request = {
        method: init?.method ?? "GET",
        path: new URL(String(input)).pathname,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      };
      sent.push(request);
      const reply = answer(request);
      if (reply instanceof Error) throw reply;
      return reply;
    });
    return { client, sent };
  };
  const labels = (...names: string[]) => names.map((name) => ({ name, color: "ededed" }));

  it("adds the label, then removes only the other labels of the fixed set", async () => {
    const { client, sent } = network((request) =>
      request.method === "POST"
        ? json(labels("bug", "code60:building", "Code60:Queued", "code60:later", "CODE60:Done"))
        : request.path.endsWith("CODE60%3ADone")
          ? json({ message: "Label does not exist" }, 404)
          : json(labels("bug")),
    );
    await client.stageLabel(TOKEN, repository, 5, "code60:building");
    expect(sent.map(({ method, path, body }) => [method, path, body])).toEqual([
      ["POST", "/repos/acme/widgets/issues/5/labels", { labels: ["code60:building"] }],
      ["DELETE", "/repos/acme/widgets/issues/5/labels/Code60%3AQueued", null],
      // Already gone: that is what was wanted.
      ["DELETE", "/repos/acme/widgets/issues/5/labels/CODE60%3ADone", null],
    ]);
  });

  it("reads the labels and removes every label of the set when the spec has no stage", async () => {
    const { client, sent } = network((request) =>
      request.method === "GET" ? json(labels("code60:in-review", "help wanted")) : json([]),
    );
    await client.stageLabel(TOKEN, repository, 12, null);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /repos/acme/widgets/issues/12/labels",
      "DELETE /repos/acme/widgets/issues/12/labels/code60%3Ain-review",
    ]);
  });

  it("marks a change nobody knows the outcome of, and stops at the first failure", async () => {
    const cases: [Response | Error, string, boolean][] = [
      [json({ message: "Validation Failed SECRET-TEXT" }, 422), "conflict", false],
      [json({ message: "Not Found" }, 404), "not-found", false],
      [json({ message: "Server Error" }, 502), "network", true],
      [new Error("Network request failed"), "network", true],
      [json({ unexpected: true }), "invalid-response", true],
    ];
    for (const [answer, expected, uncertain] of cases) {
      const { client, sent } = network(() => (answer instanceof Error ? answer : answer.clone()));
      const error = await client
        .stageLabel(TOKEN, repository, 5, "code60:done")
        .catch((cause: unknown) => cause);
      expect(sent, expected).toHaveLength(1);
      expect((error as GithubError).problem, expected).toBe(expected);
      expect((error as GithubError).uncertain, expected).toBe(uncertain);
      expect((error as GithubError).message).not.toContain("SECRET-TEXT");
    }
    const { client } = network((request) =>
      request.method === "POST"
        ? json(labels("code60:done", "code60:queued"))
        : json({ message: "Forbidden" }, 403),
    );
    const refused = await client
      .stageLabel(TOKEN, repository, 5, "code60:done")
      .catch((cause: unknown) => cause);
    expect((refused as GithubError).problem).toBe("forbidden");
  });
});
