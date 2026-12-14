import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type GithubEnvironmentToken,
  GithubEnvironmentTokenError,
  GithubKeychainError,
  GithubService,
  githubTokenKind,
  githubWriteTitle,
  takeGithubEnvironmentToken,
} from "../src/application/github.js";
import { GITHUB_LIMITS } from "../src/bridge/index.js";
import { credentialRequestSchema } from "../src/platform/credential-protocol.js";
import {
  fakeGithub,
  fakeKeychain,
  issueFixture,
  json,
  pullFixture,
  readOnlyRequest,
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
    environmentToken?: GithubEnvironmentToken | null;
  } = {},
) {
  const keychain = options.keychain ?? fakeKeychain();
  const github = fakeGithub(TOKEN, routes());
  const origin = {
    url: options.origin === undefined ? "git@github.com:acme/widgets.git" : options.origin,
  };
  const service = new GithubService({
    ...(options.credentials === false ? {} : { credentials: keychain.port }),
    ...(options.environmentToken === undefined
      ? {}
      : { environmentToken: options.environmentToken }),
    fetch: github.network,
    originUrl: async () => origin.url,
    now: () => 1_000,
    // The registered app is covered in github-sign-in.test.ts; these tests offer no sign-in.
    app: null,
  });
  return { service, keychain, github, origin };
}

describe("GitHub token from the backend environment", () => {
  it("takes the token out of the environment, and treats a blank variable as unset", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", CODE60_GITHUB_TOKEN: `  ${TOKEN}\n` };
    expect(takeGithubEnvironmentToken(env)).toEqual({ token: TOKEN });
    // Nothing that inherits this environment afterwards can see the token (SEC-4.5.3).
    expect(env).toEqual({ PATH: "/usr/bin" });
    expect(takeGithubEnvironmentToken(env)).toBeNull();

    const blank: NodeJS.ProcessEnv = { CODE60_GITHUB_TOKEN: "   " };
    expect(takeGithubEnvironmentToken(blank)).toBeNull();
    expect("CODE60_GITHUB_TOKEN" in blank).toBe(false);
  });

  it.each([
    ["an embedded space", "github pat"],
    ["a header line break", `${TOKEN}\r\nX-Injected: 1 x`],
    ["a non-ASCII character", "github-pät"],
    ["more than 255 characters", "x".repeat(256)],
  ])("keeps a token with %s out of use but still removes it", (_name, value) => {
    const env: NodeJS.ProcessEnv = { CODE60_GITHUB_TOKEN: value };
    expect(takeGithubEnvironmentToken(env)).toEqual({ token: null });
    expect("CODE60_GITHUB_TOKEN" in env).toBe(false);
  });

  it("connects without a keychain and reads the repository and tools with the token", async () => {
    const { service, github } = fixture({
      credentials: false,
      environmentToken: { token: TOKEN },
    });
    const state = await service.connection({ action: "status" });
    expect(state).toEqual({
      status: "environment",
      account: { login: "octo", name: null },
      problem: null,
      token: { kind: "other", expiresAt: null },
    });
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    const overview = await service.overview("/repo");
    expect(overview.state).toBe("ready");
    expect(overview.pullRequests).toHaveLength(2);
    expect(await service.tool("code60_github_issues", {}, "/repo")).toMatchObject({
      repository: "acme/widgets",
    });
    expect(github.requests.length).toBeGreaterThan(0);
    for (const request of github.requests) {
      expect(readOnlyRequest(request)).toBe(true);
      expect(request.url.origin).toBe("https://api.github.com");
      expect(request.authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("takes precedence over a stored token and is never copied into the keychain", async () => {
    const keychain = fakeKeychain();
    const stored = fixture({ keychain });
    await stored.service.connection({ action: "connect", token: TOKEN });
    expect(keychain.secret()).toBe(TOKEN);

    // The environment token is one GitHub rejects, so using the stored one instead would show.
    const { service, github } = fixture({ keychain, environmentToken: { token: BAD } });
    expect(await service.connection({ action: "status" })).toEqual({
      status: "environment",
      account: null,
      problem: "unauthorized",
    });
    expect(github.requests.map((request) => request.authorization)).toEqual([`Bearer ${BAD}`]);
    expect((await service.overview("/repo")).problem).toBe("unauthorized");
    expect(keychain.secret()).toBe(TOKEN);
    expect([...keychain.secrets.values()]).not.toContain(BAD);
  });

  it("refuses connect and disconnect from the browser without touching GitHub or the keychain", async () => {
    const keychain = fakeKeychain();
    await fixture({ keychain }).service.connection({ action: "connect", token: TOKEN });
    const { service, github } = fixture({ keychain, environmentToken: { token: TOKEN } });
    await expect(
      service.connection({ action: "connect", token: BAD, temporary: true }),
    ).rejects.toBeInstanceOf(GithubEnvironmentTokenError);
    await expect(service.connection({ action: "disconnect" })).rejects.toThrow(
      "CODE60_GITHUB_TOKEN",
    );
    // Refused before the replacement was verified or anything stored was removed.
    expect(github.requests).toEqual([]);
    expect(keychain.secret()).toBe(TOKEN);
    // Still live and unchanged afterwards.
    expect(await service.connection({ action: "status" })).toMatchObject({
      status: "environment",
      account: { login: "octo" },
    });
    expect((await service.overview("/repo")).state).toBe("ready");
  });

  it("reports a malformed token as rejected and never sends it", async () => {
    const { service, github } = fixture({ environmentToken: { token: null } });
    expect(await service.connection({ action: "status" })).toEqual({
      status: "environment",
      account: null,
      problem: "unauthorized",
    });
    expect((await service.overview("/repo")).state).toBe("not-connected");
    await expect(service.tool("code60_github_issues", {}, "/repo")).rejects.toThrow(
      "GitHub is not connected",
    );
    await expect(service.connection({ action: "connect", token: TOKEN })).rejects.toBeInstanceOf(
      GithubEnvironmentTokenError,
    );
    expect(github.requests).toEqual([]);
  });

  it("behaves as before when no environment token was supplied", async () => {
    const { service } = fixture({ environmentToken: null });
    expect((await service.connection({ action: "status" })).status).toBe("missing");
    expect(
      (await fixture({ credentials: false }).service.connection({ action: "status" })).status,
    ).toBe("unavailable");
  });
});

describe("GithubService repositories", () => {
  const listing = (origins: Record<string, string | null | Error>, token = false) => {
    const github = fakeGithub(TOKEN, routes());
    const read: string[] = [];
    const service = new GithubService({
      ...(token ? { environmentToken: { token: TOKEN } } : {}),
      fetch: github.network,
      originUrl: async (directory) => {
        read.push(directory);
        const origin = origins[directory];
        if (origin instanceof Error) throw origin;
        return origin ?? null;
      },
    });
    const projects = Object.keys(origins).map((directory, index) => ({
      projectId: `project-${index}`,
      label: directory.slice(1),
      directory,
    }));
    return { service, github, read, projects };
  };

  it("merges projects that share a repository, ignoring case, and sorts by owner and name", async () => {
    const { service, github, read, projects } = listing({
      "/widgets": "git@github.com:acme/widgets.git",
      "/api": "https://github.com/acme/api.git",
      "/api-hotfix": "https://github.com/Acme/API",
      "/zeta": "https://github.com/acme/Zeta.git",
    });
    expect(await service.repositories(projects)).toEqual({
      repositories: [
        {
          // The first spelling seen is kept.
          repository: { owner: "acme", name: "api" },
          projects: [
            { projectId: "project-1", label: "api" },
            { projectId: "project-2", label: "api-hotfix" },
          ],
        },
        {
          repository: { owner: "acme", name: "widgets" },
          projects: [{ projectId: "project-0", label: "widgets" }],
        },
        {
          repository: { owner: "acme", name: "Zeta" },
          projects: [{ projectId: "project-3", label: "zeta" }],
        },
      ],
      otherProjects: 0,
    });
    // Local only: every project's remote is read once and GitHub is never asked, token or not.
    expect(read).toEqual(["/widgets", "/api", "/api-hotfix", "/zeta"]);
    expect(github.requests).toEqual([]);
  });

  it("counts projects without a readable github.com origin instead of listing them", async () => {
    const { service, github, projects } = listing(
      {
        "/notes": null,
        "/mirror": "https://gitlab.com/acme/widgets.git",
        "/broken": new Error("git failed"),
        "/widgets": "https://token@github.com/acme/widgets.git",
      },
      true,
    );
    const listed = await service.repositories(projects);
    expect(listed.otherProjects).toBe(3);
    expect(listed.repositories).toEqual([
      {
        repository: { owner: "acme", name: "widgets" },
        projects: [{ projectId: "project-3", label: "widgets" }],
      },
    ]);
    // Credentials embedded in a remote URL are dropped, never listed (SEC-4.5.6).
    expect(JSON.stringify(listed)).not.toContain("token@");
    expect(github.requests).toEqual([]);
    expect(await service.repositories([])).toEqual({ repositories: [], otherProjects: 0 });
  });

  it("reads every project when more are open than one batch holds", async () => {
    const origins = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [
        `/p${index}`,
        `https://github.com/acme/r${index % 5}.git`,
      ]),
    );
    const { service, read, projects } = listing(origins);
    const listed = await service.repositories(projects);
    expect(read).toHaveLength(20);
    expect(listed.repositories.map((target) => target.projects.length)).toEqual([4, 4, 4, 4, 4]);
    // Projects stay in the order they were given within a repository.
    expect(listed.repositories[0]?.projects.map((project) => project.label)).toEqual([
      "p0",
      "p5",
      "p10",
      "p15",
    ]);
  });
});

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
      token: { kind: "other", expiresAt: null },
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
      app: null,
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
          head: "sha1",
          checks: { state: "success", total: 1, failed: 0, pending: 0 },
        },
        // The token cannot read this pull request's checks: listed, without a summary.
        expect.objectContaining({ number: 2, draft: true, checks: null }),
      ],
      issues: [expect.objectContaining({ number: 5, labels: ["bug", "help"] })],
    });
    expect(JSON.stringify(overview)).not.toContain(TOKEN);
    expect(JSON.stringify(overview)).not.toContain("evil.example");
    // One request reads the whole overview (SEC-4.5.4: the fixed read-only query).
    expect(github.requests.map(({ method, url }) => `${method} ${url.pathname}`)).toEqual([
      "GET /user",
      "POST /graphql",
    ]);
    expect(github.requests.every(readOnlyRequest)).toBe(true);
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

describe("GithubService reads across projects (SEC-4.5.15)", () => {
  const MERGED = "2026-11-06T10:00:00Z";
  function across(environmentToken: GithubEnvironmentToken | null = { token: TOKEN }) {
    const github = fakeGithub(TOKEN, {
      ...routes(),
      "/repos/acme/widgets/pulls": ({ url }) =>
        url.searchParams.get("state") === "closed"
          ? json([pullFixture(7, { merged_at: MERGED }), pullFixture(8, { merged_at: null })])
          : json([pullFixture(1), pullFixture(2, { draft: true })]),
      // Its open pull requests and issues read, but not its closed pull requests.
      "/repos/acme/limited/pulls": ({ url }) =>
        url.searchParams.get("state") === "closed"
          ? json({ message: "Resource not accessible SECRET-TEXT" }, 403)
          : json([]),
      "/repos/acme/limited/issues": () => json([]),
    });
    const origins: Record<string, string | null> = {
      "/widgets": "git@github.com:acme/widgets.git",
      "/widgets-clone": "https://github.com/acme/widgets",
      "/private": "https://github.com/acme/private.git",
      "/limited": "https://github.com/acme/limited.git",
      "/notes": null,
      "/mirror": "https://gitlab.com/acme/widgets.git",
    };
    const read: string[] = [];
    const service = new GithubService({
      environmentToken,
      fetch: github.network,
      originUrl: async (directory) => {
        read.push(directory);
        if (!(directory in origins)) throw new Error("ENOENT: the folder was moved");
        return origins[directory] ?? null;
      },
      now: () => 1_000,
      app: null,
    });
    return { github, service, read };
  }
  const named = (...directories: (string | null)[]) =>
    directories.map((directory, index) => ({ projectId: `p${index}`, directory }));

  it("reads every project on its own, so one that fails leaves the others ready", async () => {
    const { github, service } = across();
    const projects = await service.projectOverviews(
      named("/widgets", "/private", "/limited", "/notes", "/mirror", "/moved", null, "/widgets"),
    );
    expect(projects.map(({ projectId, state, problem }) => [projectId, state, problem])).toEqual([
      ["p0", "ready", null],
      // The repository is missing, or the token cannot read it.
      ["p1", "failed", "not-found"],
      // The merged read failed: the project reports it, with the repository it read.
      ["p2", "failed", "forbidden"],
      ["p3", "no-remote", null],
      ["p4", "not-github", null],
      // A folder Git cannot read has no usable remote.
      ["p5", "no-remote", null],
      // An ID the database does not know: nothing is read.
      ["p6", "no-project", null],
      ["p7", "ready", null],
    ]);
    expect(projects[0]).toEqual({
      projectId: "p0",
      state: "ready",
      problem: null,
      repository: { owner: "acme", name: "widgets" },
      pullRequests: [
        expect.objectContaining({ number: 1, checks: expect.objectContaining({ total: 1 }) }),
        expect.objectContaining({ number: 2, draft: true }),
      ],
      mergedPullRequests: [
        {
          number: 7,
          title: "Pull 7",
          author: "octo",
          branch: "feature-7",
          base: "main",
          mergedAt: MERGED,
        },
      ],
      issues: [expect.objectContaining({ number: 5 })],
      checkedAt: 1_000,
    });
    expect(projects[2]).toMatchObject({
      repository: { owner: "acme", name: "limited" },
      pullRequests: [],
      mergedPullRequests: [],
    });
    const text = JSON.stringify(projects);
    for (const hidden of [TOKEN, "SECRET-TEXT", "evil.example", "/widgets", "ENOENT"])
      expect(text).not.toContain(hidden);
    // Read only (SEC-4.5.4); the two projects of acme/widgets share one read of each kind.
    expect(github.requests.every(readOnlyRequest)).toBe(true);
    const widgets = github.requests.filter(({ url, body }) =>
      url.pathname === "/graphql"
        ? (JSON.parse(body ?? "{}") as { variables?: { name?: string } }).variables?.name ===
          "widgets"
        : url.pathname === "/repos/acme/widgets/pulls",
    );
    expect(widgets).toHaveLength(2);
  });

  it("reads every project when more are named than one batch holds, in the order named", async () => {
    const { service } = across();
    const directories = Array.from({ length: 11 }, (_, index) =>
      index % 2 ? "/widgets-clone" : "/notes",
    );
    const projects = await service.projectOverviews(named(...directories));
    expect(projects.map(({ projectId }) => projectId)).toEqual(
      directories.map((_, index) => `p${index}`),
    );
    expect(projects.map(({ state }) => state)).toEqual(
      directories.map((_, index) => (index % 2 ? "ready" : "no-remote")),
    );
  });

  it("reads nothing, not even a remote, without a GitHub connection", async () => {
    const { github, service, read } = across(null);
    const projects = await service.projectOverviews(named("/widgets", null));
    expect(projects.map(({ state }) => state)).toEqual(["not-connected", "not-connected"]);
    expect(github.requests).toEqual([]);
    expect(read).toEqual([]);
  });
});

describe("GithubService issue text for Make spec", () => {
  it("reads one issue's title and body with one GET, its body cut to the limit", async () => {
    const { service, github } = fixture();
    await service.connection({ action: "connect", token: TOKEN });
    github.requests.length = 0;
    expect(await service.issue("/repo", 5)).toEqual({
      number: 5,
      title: "Issue 5",
      body: "Issue body",
      bodyTruncated: false,
    });
    expect(github.requests.map(({ method, url }) => `${method} ${url.pathname}`)).toEqual([
      "GET /repos/acme/widgets/issues/5",
    ]);
    github.state.routes["/repos/acme/widgets/issues/6"] = () =>
      json(issueFixture(6, { body: "x".repeat(GITHUB_LIMITS.body + 5) }));
    const long = await service.issue("/repo", 6);
    expect(long.body).toHaveLength(GITHUB_LIMITS.body);
    expect(long.bodyTruncated).toBe(true);
    github.state.routes["/repos/acme/widgets/issues/7"] = () =>
      json(issueFixture(7, { body: null }));
    expect(await service.issue("/repo", 7)).toMatchObject({ body: "", bodyTruncated: false });
    expect(JSON.stringify(long)).not.toContain(TOKEN);
  });

  it("fails with fixed messages, never GitHub's own words", async () => {
    const { service, origin } = fixture();
    await expect(service.issue("/repo", 5)).rejects.toThrow("GitHub is not connected");
    await service.connection({ action: "connect", token: TOKEN });
    await expect(service.issue(null, 5)).rejects.toThrow("Open a Git project");
    await expect(service.issue("/repo", 99)).rejects.toThrow(
      "GitHub could not find this, or the token cannot read it.",
    );
    origin.url = "https://example.com/acme/widgets.git";
    await expect(service.issue("/repo", 5)).rejects.toThrow("not a github.com repository");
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

describe("GithubService shared reads and rate limits", () => {
  function clocked() {
    const clock = { now: 1_800_000_000_000 };
    const github = fakeGithub(TOKEN, routes());
    let gate: Promise<void> | undefined;
    const pulls = github.state.routes["/repos/acme/widgets/pulls"];
    github.state.routes["/repos/acme/widgets/pulls"] = async (request) => {
      await gate;
      return pulls?.(request) ?? json([]);
    };
    const service = new GithubService({
      environmentToken: { token: TOKEN },
      fetch: github.network,
      originUrl: async () => "https://github.com/acme/widgets",
      now: () => clock.now,
    });
    const reads = () => github.requests.filter((request) => request.url.pathname === "/graphql");
    const hold = () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    };
    return { clock, github, service, reads, hold };
  }

  it("answers every page and tab from one read for fifteen seconds", async () => {
    const { clock, service, reads, hold } = clocked();
    const release = hold();
    const first = service.overview("/repo");
    const second = service.overview("/repo");
    release();
    const [one, two] = await Promise.all([first, second]);
    expect(one).toEqual(two);
    expect(one.state).toBe("ready");
    expect(reads()).toHaveLength(1);
    clock.now += 14_000;
    // Still fresh: the answer and its time are the first read's.
    expect(await service.overview("/repo")).toEqual(one);
    expect(reads()).toHaveLength(1);
    clock.now += 1_000;
    expect((await service.overview("/repo")).checkedAt).toBe(clock.now);
    expect(reads()).toHaveLength(2);
  });

  it("does not share a failed read", async () => {
    const { github, service, reads } = clocked();
    github.state.offline = true;
    expect((await service.overview("/repo")).problem).toBe("network");
    github.state.offline = false;
    expect((await service.overview("/repo")).state).toBe("ready");
    expect(reads()).toHaveLength(2);
  });

  it("lets one caller leave without cancelling the read another caller waits for", async () => {
    const { service, reads, hold } = clocked();
    const release = hold();
    const leaving = new AbortController();
    const left = service.overview("/repo", leaving.signal);
    const staying = service.overview("/repo");
    leaving.abort();
    await expect(left).rejects.toThrow();
    release();
    expect((await staying).state).toBe("ready");
    expect(reads()).toHaveLength(1);
  });

  it("sends nothing with a rate-limited token until GitHub's reset time", async () => {
    const { clock, github, service } = clocked();
    const reset = clock.now + 120_000;
    github.state.routes["/graphql"] = () =>
      json({ message: "API rate limit exceeded" }, 403, {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(reset / 1000),
      });
    expect((await service.overview("/repo")).problem).toBe("rate-limited");
    const sent = github.requests.length;
    clock.now += 60_000;
    expect((await service.overview("/repo")).problem).toBe("rate-limited");
    await expect(service.tool("code60_github_issues", {}, "/repo")).rejects.toThrow("rate limit");
    expect(github.requests).toHaveLength(sent);
    delete github.state.routes["/graphql"];
    clock.now = reset;
    expect((await service.overview("/repo")).state).toBe("ready");
  });

  it("forgets the pause and shared reads when the token is replaced", async () => {
    const keychain = fakeKeychain();
    const github = fakeGithub(TOKEN, routes());
    const service = new GithubService({
      credentials: keychain.port,
      fetch: github.network,
      originUrl: async () => "https://github.com/acme/widgets",
      now: () => 1_800_000_000_000,
    });
    await service.connection({ action: "connect", token: TOKEN });
    github.state.routes["/graphql"] = () => json({}, 429, { "retry-after": "600" });
    expect((await service.overview("/repo")).problem).toBe("rate-limited");
    delete github.state.routes["/graphql"];
    await service.connection({ action: "connect", token: TOKEN });
    expect((await service.overview("/repo")).state).toBe("ready");
  });
});

describe("GithubService writes", () => {
  const HEAD = "a".repeat(40);
  function writable() {
    const github = fakeGithub(TOKEN, {
      ...routes(),
      "/repos/acme/widgets/issues/5/comments": () => json({ id: 1 }, 201),
      "/repos/acme/widgets/pulls/1/merge": () => json({ merged: true }),
    });
    const service = new GithubService({
      environmentToken: { token: TOKEN },
      fetch: github.network,
      originUrl: async () => "https://github.com/acme/widgets",
      now: () => 1_800_000_000_000,
    });
    const reads = () => github.requests.filter((request) => request.url.pathname === "/graphql");
    return { github, service, reads };
  }

  it("makes the change once and drops the shared read so the next one shows it", async () => {
    const { github, service, reads } = writable();
    expect((await service.overview("/repo")).state).toBe("ready");
    expect(
      await service.write("/repo", {
        action: "comment",
        target: "issue",
        number: 5,
        body: "Thanks",
      }),
    ).toEqual({ done: true, problem: null, uncertain: false });
    expect(
      github.requests.filter(
        (request) => request.method !== "GET" && request.url.pathname !== "/graphql",
      ),
    ).toHaveLength(1);
    await service.overview("/repo");
    expect(reads()).toHaveLength(2);
  });

  it("reports a refused change, and an uncertain one without sending it again", async () => {
    const { github, service, reads } = writable();
    github.state.routes["/repos/acme/widgets/pulls/1/merge"] = () =>
      json({ message: "Pull Request is not mergeable" }, 405);
    const merge = { action: "merge", number: 1, method: "squash", head: HEAD } as const;
    expect(await service.write("/repo", merge)).toEqual({
      done: false,
      problem: "conflict",
      uncertain: false,
    });
    await service.overview("/repo");
    github.state.offline = true;
    const sent = github.requests.length;
    expect(await service.write("/repo", merge)).toEqual({
      done: false,
      problem: "network",
      uncertain: true,
    });
    expect(github.requests).toHaveLength(sent + 1);
    // An uncertain change also drops the shared read: the next one shows whether it happened.
    github.state.offline = false;
    await service.overview("/repo");
    expect(reads()).toHaveLength(2);
  });

  describe("the Factory's pull request (SEC-4.5.4)", () => {
    const pull = {
      head: "code60/factory-01900000-0000-4000-8000-000000000001",
      base: "main",
      title: "Inbox alerts",
      body: "## Intent",
    };
    const changes = (github: ReturnType<typeof fakeGithub>) =>
      github.requests.filter(
        (request) => request.method !== "GET" && request.url.pathname !== "/graphql",
      );

    it("opens it once in the project's own repository and drops the shared read", async () => {
      const { github, service, reads } = writable();
      github.state.routes["/repos/acme/widgets/pulls"] = () => json({ number: 12 }, 201);
      await service.overview("/repo");
      expect(await service.openFactoryPullRequest("/repo", pull)).toEqual({
        repository: "acme/widgets",
        number: 12,
      });
      expect(changes(github).map((request) => request.url.pathname)).toEqual([
        "/repos/acme/widgets/pulls",
      ]);
      await service.overview("/repo");
      expect(reads()).toHaveLength(2);
    });

    it("refuses any branch that is not a Factory branch, before any request", async () => {
      const { github, service } = writable();
      for (const head of [
        "main",
        "code60/workflow-01900000-0000-4000-8000-000000000001",
        "code60/factory-x",
        "someone:code60/factory-01900000-0000-4000-8000-000000000001",
      ])
        await expect(service.openFactoryPullRequest("/repo", { ...pull, head })).rejects.toThrow();
      await expect(
        service.openFactoryPullRequest("/repo", { ...pull, base: "-x" }),
      ).rejects.toThrow();
      expect(changes(github)).toEqual([]);
    });

    it("reports a refusal, and no answer as uncertain, without sending it again", async () => {
      const { github, service } = writable();
      github.state.routes["/repos/acme/widgets/pulls"] = () => json({ message: "exists" }, 422);
      await expect(service.openFactoryPullRequest("/repo", pull)).rejects.toMatchObject({
        problem: "conflict",
        uncertain: false,
      });
      github.state.offline = true;
      await expect(service.openFactoryPullRequest("/repo", pull)).rejects.toMatchObject({
        problem: "network",
        uncertain: true,
      });
      expect(changes(github)).toHaveLength(2);
    });
  });

  describe("the Factory's stage labels (SEC-4.5.16)", () => {
    const changes = (github: ReturnType<typeof fakeGithub>) =>
      github.requests.filter(
        (request) => request.method !== "GET" && request.url.pathname !== "/graphql",
      );

    it("labels an item of the project's own repository and drops the shared read", async () => {
      const { github, service, reads } = writable();
      github.state.routes["/repos/acme/widgets/issues/5/labels"] = () =>
        json([{ name: "code60:building" }, { name: "bug" }]);
      await service.overview("/repo");
      await service.factoryStageLabel("/repo", 5, "code60:building");
      expect(changes(github).map((request) => request.url.pathname)).toEqual([
        "/repos/acme/widgets/issues/5/labels",
      ]);
      await service.overview("/repo");
      expect(reads()).toHaveLength(2);
    });

    it("refuses a label outside the set or a number that is not one, before any request", async () => {
      const { github, service } = writable();
      const sent = github.requests.length;
      await expect(service.factoryStageLabel("/repo", 5, "bug" as never)).rejects.toThrow(
        "Could not label this item: the label is not a Factory stage label.",
      );
      await expect(service.factoryStageLabel("/repo", 0, null)).rejects.toThrow(
        "Could not label this item: its number is not valid.",
      );
      expect(github.requests).toHaveLength(sent);
    });

    it("reports a refusal, and no answer as uncertain", async () => {
      const { github, service } = writable();
      github.state.routes["/repos/acme/widgets/issues/5/labels"] = () =>
        json({ message: "Validation Failed" }, 422);
      await expect(service.factoryStageLabel("/repo", 5, "code60:done")).rejects.toMatchObject({
        problem: "conflict",
        uncertain: false,
      });
      github.state.offline = true;
      await expect(service.factoryStageLabel("/repo", 5, "code60:done")).rejects.toMatchObject({
        problem: "network",
        uncertain: true,
      });
    });
  });

  it("refuses without a token or a github.com repository, before any request", async () => {
    const github = fakeGithub(TOKEN, routes());
    const origin = { url: "https://gitlab.com/acme/widgets" as string | null };
    const service = new GithubService({
      credentials: fakeKeychain().port,
      fetch: github.network,
      originUrl: async () => origin.url,
    });
    const comment = { action: "comment", target: "issue", number: 5, body: "Hi" } as const;
    await expect(service.write("/repo", comment)).rejects.toThrow("not connected");
    await service.connection({ action: "connect", token: TOKEN });
    const sent = github.requests.length;
    await expect(service.write(null, comment)).rejects.toThrow("Open a Git project");
    await expect(service.write("/repo", comment)).rejects.toThrow("not a github.com repository");
    origin.url = null;
    await expect(service.write("/repo", comment)).rejects.toThrow("no origin remote");
    expect(github.requests).toHaveLength(sent);
  });
});

describe("GithubService agent writes", () => {
  const HEAD = "0123456789abcdef0123456789abcdef01234567";
  const merge = { action: "merge", number: 1, method: "squash", head: HEAD } as const;
  function writable(origin = { url: "https://github.com/acme/widgets" as string | null }) {
    const github = fakeGithub(TOKEN, {
      ...routes(),
      "/repos/acme/widgets/pulls/1/merge": () => json({ merged: true }),
    });
    const service = new GithubService({
      environmentToken: { token: TOKEN },
      fetch: github.network,
      originUrl: async () => origin.url,
      now: () => 1_800_000_000_000,
    });
    const changes = () => github.requests.filter((request) => !readOnlyRequest(request));
    return { github, service, changes, origin };
  }

  it("names the change, the item and the repository in what the user is asked", () => {
    expect(githubWriteTitle(merge, "acme/widgets")).toBe(
      "GitHub: merge pull request #1 in acme/widgets (squash, head commit 0123456)",
    );
    expect(
      githubWriteTitle(
        { action: "set-state", target: "issue", number: 3, state: "closed" },
        "acme/widgets",
      ),
    ).toBe("GitHub: close issue #3 in acme/widgets");
    expect(
      githubWriteTitle({ action: "set-state", target: "pull", number: 3, state: "open" }, "a/b"),
    ).toBe("GitHub: reopen pull request #3 in a/b");
    expect(githubWriteTitle({ action: "rerun-failed", number: 2, head: HEAD }, "a/b")).toBe(
      "GitHub: rerun the failed GitHub Actions runs of pull request #2 in a/b (head commit 0123456)",
    );
    const comment = githubWriteTitle(
      { action: "comment", target: "issue", number: 3, body: "x".repeat(2_500) },
      "a/b",
    );
    expect(comment).toMatch(
      /^GitHub: comment on issue #3 in a\/b as the connected account:\n\nx+…$/,
    );
    expect(comment.length).toBeLessThan(2_100);
  });

  it("sends nothing unless approved, and sends an approved change once", async () => {
    const { service, changes } = writable();
    const titles: string[] = [];
    await expect(
      service.agentWrite("/repo", merge, async (title) => {
        titles.push(title);
        return false;
      }),
    ).rejects.toThrow("The user did not allow this GitHub change. Nothing was sent.");
    expect(changes()).toHaveLength(0);
    expect(titles).toEqual([
      "GitHub: merge pull request #1 in acme/widgets (squash, head commit 0123456)",
    ]);
    expect(await service.agentWrite("/repo", merge, async () => true)).toEqual({
      repository: "acme/widgets",
      done: true,
    });
    expect(changes()).toHaveLength(1);
  });

  it("asks nobody when the change cannot be made, and reports refusals in fixed text", async () => {
    const { github, service, changes, origin } = writable();
    let asked = 0;
    const approve = async () => {
      asked += 1;
      return true;
    };
    origin.url = null;
    await expect(service.agentWrite("/repo", merge, approve)).rejects.toThrow("no origin remote");
    await expect(service.agentWrite(null, merge, approve)).rejects.toThrow("Open a Git project");
    expect(asked).toBe(0);
    origin.url = "https://github.com/acme/widgets";
    github.state.routes["/repos/acme/widgets/pulls/1/merge"] = () =>
      json({ message: "Head branch was modified" }, 409);
    await expect(service.agentWrite("/repo", merge, approve)).rejects.toThrow(
      "GitHub refused this change in the item's current state.",
    );
    github.state.offline = true;
    await expect(service.agentWrite("/repo", merge, approve)).rejects.toThrow(
      "may or may not have happened",
    );
    // Each approved change went out once; nothing was retried.
    expect(changes()).toHaveLength(2);
    expect(asked).toBe(2);
  });

  it("sends nothing when the remote changed while the user was deciding", async () => {
    const { service, changes, origin } = writable();
    await expect(
      service.agentWrite("/repo", merge, async () => {
        origin.url = "https://github.com/acme/other";
        return true;
      }),
    ).rejects.toThrow("origin remote changed during the approval");
    expect(changes()).toHaveLength(0);
  });
});

it("tells fine-grained and classic personal access tokens apart by their prefix", () => {
  // Short stand-ins: the prefix is all that is read.
  expect(githubTokenKind("github_pat_x")).toBe("fine-grained");
  expect(githubTokenKind("ghp_x")).toBe("classic");
  for (const token of ["gho_x", "ghu_x", "x"]) expect(githubTokenKind(token)).toBe("other");
});

describe("GithubService changes through the Code60 GitHub App", () => {
  const APP_TOKEN = syntheticSecret("github", "app", "service", "fixture");
  const pull = {
    head: "code60/factory-01900000-0000-4000-8000-000000000001",
    base: "main",
    title: "Inbox alerts",
    body: "## Intent",
  };
  const comment = { action: "comment", target: "issue", number: 5, body: "Thanks" } as const;
  const refused = () => json({ message: "Resource not accessible by integration" }, 403);
  const installation = (login: string, selection: "all" | "selected", id = 7) => ({
    id,
    account: { login },
    repository_selection: selection,
  });

  async function signedIn(installations: unknown[], repositories: Record<number, string[]> = {}) {
    const github = fakeGithub(APP_TOKEN, {
      ...routes(),
      "/repos/acme/widgets/pulls": refused,
      "/repos/acme/widgets/issues/5/comments": refused,
      "/user/installations": () => json({ total_count: installations.length, installations }),
    });
    for (const [id, names] of Object.entries(repositories))
      github.state.routes[`/user/installations/${id}/repositories`] = () =>
        json({
          total_count: names.length,
          repositories: names.map((full_name) => ({ full_name })),
        });
    const keychain = fakeKeychain();
    await keychain.port({
      action: "set",
      service: "code60.integration.github",
      account: createHash("sha256").update("code60.integration.github.token").digest("hex"),
      secret: `code60-app ${JSON.stringify({
        kind: "app",
        accessToken: APP_TOKEN,
        expiresAt: null,
        refreshToken: null,
        refreshExpiresAt: null,
      })}`,
    });
    const service = new GithubService({
      credentials: keychain.port,
      fetch: github.network,
      originUrl: async () => "https://github.com/acme/widgets",
      now: () => 1_800_000_000_000,
      app: null,
    });
    const changes = () => github.requests.filter((request) => !readOnlyRequest(request));
    return { github, service, changes };
  }

  it("says the App is not installed, with where to install it, and sends the change once", async () => {
    const { service, changes } = await signedIn([installation("someone-else", "all")]);
    const opening = service.openFactoryPullRequest("/repo", pull);
    await expect(opening).rejects.toMatchObject({
      problem: "app-not-installed",
      uncertain: false,
    });
    await expect(opening).rejects.toThrow(
      "https://github.com/apps/code60-github-plugin/installations/new",
    );
    expect(await service.write("/repo", comment)).toEqual({
      done: false,
      problem: "app-not-installed",
      uncertain: false,
    });
    expect(changes()).toHaveLength(2);
  });

  it("finds the repository among the ones an installation was given", async () => {
    const missing = await signedIn([installation("ACME", "selected")], {
      7: ["acme/gadgets"],
    });
    expect((await missing.service.write("/repo", comment)).problem).toBe("app-not-installed");
    const present = await signedIn([installation("acme", "selected")], {
      7: ["acme/gadgets", "Acme/Widgets"],
    });
    expect((await present.service.write("/repo", comment)).problem).toBe("forbidden");
  });

  it("keeps GitHub's own refusal when the App is installed or the check cannot be made", async () => {
    const all = await signedIn([installation("acme", "all")]);
    await expect(all.service.openFactoryPullRequest("/repo", pull)).rejects.toMatchObject({
      problem: "forbidden",
    });
    const broken = await signedIn([]);
    broken.github.state.routes["/user/installations"] = () => json({ message: "boom" }, 500);
    expect((await broken.service.write("/repo", comment)).problem).toBe("forbidden");
  });

  it("never checks installations for a personal access token or another kind of refusal", async () => {
    const github = fakeGithub(TOKEN, {
      ...routes(),
      "/repos/acme/widgets/issues/5/comments": refused,
      "/repos/acme/widgets/pulls": () => json({ message: "exists" }, 422),
    });
    const service = new GithubService({
      environmentToken: { token: TOKEN },
      fetch: github.network,
      originUrl: async () => "https://github.com/acme/widgets",
      now: () => 1_800_000_000_000,
      app: null,
    });
    expect((await service.write("/repo", comment)).problem).toBe("forbidden");
    const app = await signedIn([]);
    app.github.state.routes["/repos/acme/widgets/pulls"] = () => json({ message: "exists" }, 422);
    await expect(app.service.openFactoryPullRequest("/repo", pull)).rejects.toMatchObject({
      problem: "conflict",
    });
    expect(
      [...github.requests, ...app.github.requests].filter((request) =>
        request.url.pathname.startsWith("/user/installations"),
      ),
    ).toEqual([]);
  });
});
