import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type {
  GithubConnectionState,
  GithubOverview,
  GithubProjects,
  GithubRepositories,
} from "../bridge/index.js";
import { startGateway } from "./server.js";

// The version a page from this build sends; vitest.config.ts fills it in from package.json.
declare const __CODE60_VERSION__: string;

const owned: { directory: string; gateway: Awaited<ReturnType<typeof startGateway>> }[] = [];

afterEach(async () => {
  for (const fixture of owned.splice(0)) {
    await fixture.gateway.stop();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

/**
 * Seam test (TEST-1.3.1): the real gateway composes the real controller, GitHub service and
 * credential helper. No token is ever stored here, so no request leaves the machine.
 */
it("serves the GitHub operations to the controlling page and validates their inputs", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "code60-github-gw-")));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<!doctype html><title>Code60</title>");
  // Hermetic: a token in the developer's own shell must never reach GitHub from this test.
  const { CODE60_GITHUB_TOKEN: _ambient, ...ambient } = process.env;
  const gateway = await startGateway({
    env: {
      ...ambient,
      HOME: directory,
      SHELL: "/bin/sh",
      XDG_DATA_HOME: join(directory, "data"),
      XDG_STATE_HOME: join(directory, "state"),
      XDG_CONFIG_HOME: join(directory, "config"),
    },
    assets,
    roots: [directory],
  });
  owned.push({ directory, gateway });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${gateway.origin}${path}`, {
      method: "POST",
      headers: { Origin: gateway.origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const session = (await (await post("/api/connect", { version: __CODE60_VERSION__ })).json()) as {
    token: string;
    generation: number;
  };
  const auth = {
    "X-Code60-Session": session.token,
    "X-Code60-Generation": String(session.generation),
    "X-Code60-Client": crypto.randomUUID(),
  };
  const call = (operation: string, value?: unknown) =>
    post(
      "/api/operation",
      { id: crypto.randomUUID(), operation, ...(value === undefined ? {} : { value }) },
      auth,
    );
  const events = new AbortController();
  const stream = await fetch(`${gateway.origin}/api/events`, {
    headers: auth,
    signal: events.signal,
  });
  expect(stream.status).toBe(200);
  const reader = stream.body?.getReader();
  if (!reader) throw new Error("Missing browser event stream");
  const draining = (async () => {
    try {
      while (!(await reader.read()).done) {
        /* Drain SSE frames while the test page is attached. */
      }
    } catch {
      /* Stream aborted during teardown. */
    }
  })();
  try {
    const status = await call("github-connection", { action: "status" });
    expect(status.status).toBe(200);
    const connection = (await status.json()) as GithubConnectionState;
    // No token exists in a fresh home; the keychain itself may be absent on this host.
    expect(["missing", "locked", "unavailable"]).toContain(connection.status);
    expect(connection.account).toBeNull();
    expect(connection.problem).toBeNull();

    const overview = await call("github-overview");
    expect(overview.status).toBe(200);
    expect((await overview.json()) as GithubOverview).toMatchObject({
      state: "not-connected",
      repository: null,
      pullRequests: [],
      issues: [],
    });

    // An explicit null means the selected project, as an absent value does.
    expect((await call("github-overview", null)).status).toBe(200);

    // No project is open, so the local listing is empty; it needs no token.
    const repositories = await call("github-repositories");
    expect(repositories.status).toBe(200);
    const listed = (await repositories.json()) as GithubRepositories;
    expect(listed).toEqual({
      databaseEpoch: expect.any(Number),
      repositories: [],
      otherProjects: 0,
    });

    const projectId = crypto.randomUUID();
    // A known project named by stored ID: none is known here, so nothing is read for it.
    const { databaseEpoch } = listed;
    const projects = await call("github-projects", { projectIds: [projectId], databaseEpoch });
    expect(projects.status).toBe(200);
    expect(((await projects.json()) as GithubProjects).projects).toEqual([
      expect.objectContaining({ projectId, repository: null, mergedPullRequests: [] }),
    ]);

    for (const [operation, value] of [
      ["github-connection", { action: "read-token" }],
      ["github-connection", { action: "connect", token: "has space" }],
      ["github-connection", undefined],
      // SEC-4.5.8: a project is named only by opaque identity, never by repository or path.
      ["github-overview", { repository: "other/repo" }],
      ["github-overview", { projectId }],
      ["github-overview", { databaseEpoch: 0 }],
      ["github-overview", { projectId: "not-a-uuid", databaseEpoch: 0 }],
      ["github-overview", { projectId, databaseEpoch: -1 }],
      ["github-overview", { projectId, databaseEpoch: 0, project: "/etc" }],
      ["github-overview", { projectId, databaseEpoch: 0, repository: "other/repo" }],
      // Well formed, but it names no open project.
      ["github-overview", { projectId, databaseEpoch: 0 }],
      // One issue, by number, of an open project named by opaque identity.
      ["github-issue", { projectId, databaseEpoch: 0 }],
      ["github-issue", { projectId, databaseEpoch: 0, number: 0 }],
      ["github-issue", { projectId, databaseEpoch: 0, number: 1, repository: "other/repo" }],
      ["github-issue", { projectId: "not-a-uuid", databaseEpoch: 0, number: 1 }],
      ["github-issue", { projectId, databaseEpoch: 0, number: 1 }],
      // SEC-4.5.4: only the fixed changes, to an open project named by opaque identity.
      ["github-write", { projectId, databaseEpoch: 0, write: { action: "delete-repo" } }],
      ["github-write", { projectId, databaseEpoch: 0, write: { action: "merge", number: 1 } }],
      [
        "github-write",
        {
          projectId,
          databaseEpoch: 0,
          write: { action: "merge", number: 1, method: "merge", head: "main" },
        },
      ],
      [
        "github-write",
        {
          projectId,
          databaseEpoch: 0,
          write: { action: "comment", target: "pull", number: 1, body: "   " },
        },
      ],
      [
        "github-write",
        {
          projectId,
          databaseEpoch: 0,
          repository: "other/repo",
          write: { action: "comment", target: "issue", number: 1, body: "hi" },
        },
      ],
      [
        "github-write",
        {
          projectId,
          databaseEpoch: 0,
          write: { action: "comment", target: "issue", number: 1, body: "x".repeat(65_537) },
        },
      ],
      // Well formed, but it names no open project.
      [
        "github-write",
        {
          projectId,
          databaseEpoch: 0,
          write: { action: "comment", target: "issue", number: 1, body: "hi" },
        },
      ],
      // SEC-4.5.15: known projects only by stored ID, at most 32, each once.
      ["github-projects", undefined],
      ["github-projects", { projectIds: [], databaseEpoch: 0 }],
      ["github-projects", { projectIds: [projectId] }],
      ["github-projects", { projectIds: [projectId, projectId], databaseEpoch: 0 }],
      ["github-projects", { projectIds: ["/etc"], databaseEpoch: 0 }],
      ["github-projects", { projectIds: [projectId], databaseEpoch: 0, project: "/etc" }],
      [
        "github-projects",
        {
          projectIds: Array.from({ length: 33 }, () => crypto.randomUUID()),
          databaseEpoch: 0,
        },
      ],
      // Well formed, but for a database that is no longer current.
      ["github-projects", { projectIds: [projectId], databaseEpoch: 1_000 }],
      ["github-repositories", {}],
      ["github-repositories", { projectId, databaseEpoch: 0 }],
    ] as const)
      expect((await call(operation, value)).status, JSON.stringify(value)).not.toBe(200);

    // The gateway stays live after rejected requests.
    expect((await call("github-connection", { action: "status" })).status).toBe(200);
  } finally {
    events.abort();
    await draining;
  }
});
