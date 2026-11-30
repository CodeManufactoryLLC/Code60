import { describe, expect, it } from "vitest";
import { GithubKeychainError, GithubService } from "../src/application/github.js";
import { credentialRequestSchema } from "../src/platform/credential-protocol.js";
import {
  fakeGithub,
  fakeKeychain,
  issueFixture,
  json,
  pullFixture,
} from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const TOKEN = syntheticSecret("github", "pat", "service", "fixture");
const BAD = syntheticSecret("github", "pat", "service", "rejected");

const routes = () => ({
  "/user": () => json({ login: "octo", name: null }),
  "/repos/acme/widgets/pulls": () => json([pullFixture(1), pullFixture(2, { draft: true })]),
  "/repos/acme/widgets/pulls/2": () => json(pullFixture(2)),
  "/repos/acme/widgets/issues": () => json([issueFixture(5)]),
  "/repos/acme/widgets/issues/5": () => json(issueFixture(5)),
  "/repos/acme/widgets/commits/sha1/check-runs": () =>
    json({
      total_count: 1,
      check_runs: [{ name: "ci", status: "completed", conclusion: "success" }],
    }),
  "/repos/acme/widgets/commits/sha2/check-runs": () =>
    json({ message: "Resource not accessible by personal access token" }, 403),
  "/repos/acme/widgets/commits/main/check-runs": () => json({ total_count: 0, check_runs: [] }),
});

function fixture(
  options: {
    keychain?: ReturnType<typeof fakeKeychain>;
    origin?: string | null;
    credentials?: boolean;
  } = {},
) {
  const keychain = options.keychain ?? fakeKeychain();
  const github = fakeGithub(TOKEN, routes());
  const origin = {
    url: options.origin === undefined ? "git@github.com:acme/widgets.git" : options.origin,
  };
  const service = new GithubService({
    ...(options.credentials === false ? {} : { credentials: keychain.port }),
    fetch: github.network,
    originUrl: async () => origin.url,
    now: () => 1_000,
  });
  return { service, keychain, github, origin };
}

describe("GithubService connection", () => {
  it("stores a token at the fixed keychain address the credential helper accepts", async () => {
    const seen: unknown[] = [];
    const keychain = fakeKeychain();
    const github = fakeGithub(TOKEN, routes());
    const service = new GithubService({
      credentials: async (request) => {
        seen.push(credentialRequestSchema.parse(request));
        return keychain.port(request);
      },
      fetch: github.network,
      originUrl: async () => null,
    });
    await service.connection({ action: "connect", token: TOKEN });
    expect(seen).toContainEqual(
      expect.objectContaining({ action: "set", service: "code60.integration.github" }),
    );
  });

  it("verifies, stores, reports and removes the token without ever returning it", async () => {
    const { service, keychain } = fixture();
    expect(await service.connection({ action: "status" })).toEqual({
      status: "missing",
      account: null,
      problem: null,
    });
    const connected = await service.connection({ action: "connect", token: TOKEN });
    expect(connected).toEqual({
      status: "connected",
      account: { login: "octo", name: null },
      problem: null,
    });
    expect(JSON.stringify(connected)).not.toContain(TOKEN);
    expect(keychain.secret()).toBe(TOKEN);
    expect(await service.connection({ action: "disconnect" })).toEqual({
      status: "missing",
      account: null,
      problem: null,
    });
    expect(keychain.secret()).toBeNull();
    // Still live after a disconnect: a new connection works.
    expect((await service.connection({ action: "connect", token: TOKEN })).status).toBe(
      "connected",
    );
  });

  it("never lets a token GitHub rejects replace a stored one", async () => {
    const { service, keychain } = fixture();
    await service.connection({ action: "connect", token: TOKEN });
    await expect(service.connection({ action: "connect", token: BAD })).rejects.toThrow(
      "GitHub rejected the token",
    );
    expect(keychain.secret()).toBe(TOKEN);
    expect((await service.connection({ action: "status" })).account?.login).toBe("octo");
  });

  it("needs explicit consent to keep the token in memory when no keychain is usable", async () => {
    for (const status of ["unavailable", "locked"] as const) {
      const { service, keychain } = fixture({ keychain: fakeKeychain(status) });
      expect((await service.connection({ action: "status" })).status).toBe(status);
      await expect(service.connection({ action: "connect", token: TOKEN })).rejects.toBeInstanceOf(
        GithubKeychainError,
      );
      expect((await service.connection({ action: "status" })).status).toBe(status);
      expect(
        await service.connection({ action: "connect", token: TOKEN, temporary: true }),
      ).toMatchObject({ status: "temporary", account: { login: "octo" } });
      expect(keychain.secret()).toBeNull();
      expect((await service.overview("/repo")).state).toBe("ready");
    }
  });

  it("drops the memory copy on disconnect and refuses to hide a locked keychain removal", async () => {
    const unavailable = fixture({ keychain: fakeKeychain("unavailable") });
    await unavailable.service.connection({ action: "connect", token: TOKEN, temporary: true });
    expect((await unavailable.service.connection({ action: "disconnect" })).status).toBe(
      "unavailable",
    );
    expect((await unavailable.service.overview("/repo")).state).toBe("not-connected");

    const locked = fixture();
    await locked.service.connection({ action: "connect", token: TOKEN });
    locked.keychain.state.status = "locked";
    await expect(locked.service.connection({ action: "disconnect" })).rejects.toThrow(
      "Could not remove the GitHub token",
    );
    locked.keychain.state.status = "available";
    expect(locked.keychain.secret()).toBe(TOKEN);
    expect((await locked.service.connection({ action: "disconnect" })).status).toBe("missing");
  });

  it("reports a stored token GitHub revoked, then recovers when GitHub accepts it again", async () => {
    const { service, github } = fixture();
    await service.connection({ action: "connect", token: TOKEN });
    const revoked = () => json({ message: "Bad credentials" }, 401);
    github.state.routes = { "/user": revoked, "/repos/acme/widgets/pulls": revoked };
    expect(await service.overview("/repo")).toMatchObject({
      state: "failed",
      problem: "unauthorized",
      repository: { owner: "acme", name: "widgets" },
    });
    // The verified account is dropped, so the status asks GitHub again and shows the problem.
    expect(await service.connection({ action: "status" })).toEqual({
      status: "connected",
      account: null,
      problem: "unauthorized",
    });
    github.state.routes = routes();
    expect((await service.connection({ action: "status" })).account?.login).toBe("octo");
    expect((await service.overview("/repo")).state).toBe("ready");
  });

  it("reports unavailable without a credential store and a thrown keychain as unavailable", async () => {
    const none = fixture({ credentials: false });
    expect(await none.service.connection({ action: "connect", token: TOKEN })).toEqual({
      status: "unavailable",
      account: null,
      problem: null,
    });
    expect((await none.service.overview("/repo")).state).toBe("not-connected");
    const broken = new GithubService({
      credentials: async () => {
        throw new Error("helper crashed");
      },
      fetch: fakeGithub(TOKEN, routes()).network,
      originUrl: async () => null,
    });
    expect((await broken.connection({ action: "status" })).status).toBe("unavailable");
    await expect(broken.connection({ action: "connect", token: TOKEN })).rejects.toBeInstanceOf(
      GithubKeychainError,
    );
    expect((await broken.connection({ action: "disconnect" })).status).toBe("unavailable");
  });

  it("shows a problem instead of an account while GitHub is unreachable, then recovers", async () => {
    const { service, keychain, github } = fixture();
    await service.connection({ action: "connect", token: TOKEN });
    // A fresh process has no cached account and must ask GitHub.
    const restarted = new GithubService({
      credentials: keychain.port,
      fetch: github.network,
      originUrl: async () => "https://github.com/acme/widgets",
    });
    github.state.offline = true;
    expect(await restarted.connection({ action: "status" })).toEqual({
      status: "connected",
      account: null,
      problem: "network",
    });
    expect(await restarted.overview("/repo")).toMatchObject({
      state: "failed",
      problem: "network",
    });
    github.state.offline = false;
    expect((await restarted.connection({ action: "status" })).account).toEqual({
      login: "octo",
      name: null,
    });
    expect((await restarted.overview("/repo")).state).toBe("ready");
  });
});

describe("GithubService overview", () => {
  it("reads open pull requests with check summaries and open issues", async () => {
    const { service, github } = fixture();
    expect((await service.overview("/repo")).state).toBe("not-connected");
    expect(github.requests).toHaveLength(0);
    await service.connection({ action: "connect", token: TOKEN });
    const overview = await service.overview("/repo");
    expect(overview).toEqual({
      state: "ready",
      problem: null,
      repository: { owner: "acme", name: "widgets" },
      checkedAt: 1_000,
      pullRequests: [
        {
          number: 1,
          title: "Pull 1",
          author: "octo",
          draft: false,
          branch: "feature-1",
          base: "main",
          updatedAt: "2026-11-05T15:00:00Z",
          checks: { state: "success", total: 1, failed: 0, pending: 0 },
        },
        // The token cannot read this pull request's checks: listed, without a summary.
        expect.objectContaining({ number: 2, draft: true, checks: null }),
      ],
      issues: [expect.objectContaining({ number: 5, labels: ["bug", "help"] })],
    });
    expect(JSON.stringify(overview)).not.toContain(TOKEN);
    expect(JSON.stringify(overview)).not.toContain("evil.example");
    expect(github.requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("explains a missing project, a missing remote and a remote that is not github.com", async () => {
    const { service, origin, github } = fixture();
    await service.connection({ action: "connect", token: TOKEN });
    const before = github.requests.length;
    expect((await service.overview(null)).state).toBe("no-project");
    origin.url = null;
    expect((await service.overview("/repo")).state).toBe("no-remote");
    origin.url = "https://gitlab.com/acme/widgets.git";
    expect((await service.overview("/repo")).state).toBe("not-github");
    // No request leaves the backend for a repository that is not on github.com.
    expect(github.requests).toHaveLength(before);
  });
});

describe("GithubService agent tools", () => {
  it("returns bounded read-only results marked as untrusted, never the token", async () => {
    const { service } = fixture();
    await service.connection({ action: "connect", token: TOKEN });
    const list = (await service.tool("code60_github_pull_requests", {}, "/repo")) as {
      repository: string;
      notice: string;
      pullRequests: { number: number; head: string }[];
    };
    expect(list.repository).toBe("acme/widgets");
    expect(list.notice).toContain("untrusted");
    expect(list.pullRequests.map((pull) => [pull.number, pull.head])).toEqual([
      [1, "sha1"],
      [2, "sha2"],
    ]);
    await expect(
      service.tool("code60_github_pull_requests", { number: 2 }, "/repo"),
    ).rejects.toThrow("does not have permission");
    expect(await service.tool("code60_github_issues", undefined, "/repo")).toMatchObject({
      issues: [{ number: 5 }],
    });
    expect(await service.tool("code60_github_issues", { number: 5 }, "/repo")).toMatchObject({
      issue: { number: 5, body: "Issue body", bodyTruncated: false },
    });
    expect(await service.tool("code60_github_checks", { ref: "main" }, "/repo")).toMatchObject({
      ref: "main",
      summary: { state: "none", total: 0 },
      checkRuns: [],
    });
    const all = JSON.stringify([
      list,
      await service.tool("code60_github_issues", { number: 5 }, "/repo"),
    ]);
    expect(all).not.toContain(TOKEN);
  });

  it("reads one pull request with its body and check summary", async () => {
    const { service, github } = fixture();
    await service.connection({ action: "connect", token: TOKEN });
    github.state.routes["/repos/acme/widgets/pulls/1"] = () => json(pullFixture(1));
    expect(await service.tool("code60_github_pull_requests", { number: 1 }, "/repo")).toMatchObject(
      {
        pullRequest: {
          number: 1,
          body: "Body text",
          checks: { state: "success", total: 1, failed: 0, pending: 0 },
        },
      },
    );
  });

  it("rejects invalid arguments and every state without a readable repository", async () => {
    const { service, origin } = fixture();
    await expect(service.tool("code60_github_issues", {}, "/repo")).rejects.toThrow(
      "GitHub is not connected",
    );
    await service.connection({ action: "connect", token: TOKEN });
    await expect(service.tool("code60_github_issues", {}, null)).rejects.toThrow(
      "Open a Git project",
    );
    for (const args of [{ ref: "../../user" }, { ref: "a//b" }, { ref: "a b" }, {}, { ref: 1 }])
      await expect(service.tool("code60_github_checks", args, "/repo")).rejects.toThrow();
    await expect(
      service.tool("code60_github_pull_requests", { number: 0 }, "/repo"),
    ).rejects.toThrow();
    await expect(
      service.tool("code60_github_issues", { number: 5, extra: true }, "/repo"),
    ).rejects.toThrow();
    origin.url = null;
    await expect(service.tool("code60_github_issues", {}, "/repo")).rejects.toThrow("no origin");
    origin.url = "https://example.com/acme/widgets.git";
    await expect(service.tool("code60_github_issues", {}, "/repo")).rejects.toThrow(
      "not a github.com repository",
    );
  });
});
