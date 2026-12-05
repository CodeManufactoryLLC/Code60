import { describe, expect, it } from "vitest";
import { octokitGithub } from "../src/application/github-octokit.js";
import { GithubError, parseGithubRemote, summarizeChecks } from "../src/application/github-port.js";
import { GITHUB_REST_API_VERSION } from "../src/bridge/index.js";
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
    expect(await client.account(TOKEN)).toEqual({ login: "octo", name: "Octo Cat" });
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
