import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import type { CoreDeps } from "../src/core/index.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";
import { fakeGithub, fakeKeychain, json } from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const TOKEN = syntheticSecret("github", "pat", "controller", "fixture");
const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function fixture(keychain = fakeKeychain(), environmentToken: string | null = null) {
  const dir = await fs.mkdtemp(join(tmpdir(), "code60-github-controller-"));
  directories.push(dir);
  const github = fakeGithub(TOKEN, { "/user": () => json({ login: "octo", name: "Octo" }) });
  const agents = new FakeAgents();
  const controller = new ApplicationHost(
    {
      agents,
      fs: fs as unknown as CoreDeps["fs"],
      git: new FakeGit(),
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") },
    { confirm: async () => true },
    {
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
      providerCredentials: keychain.port,
      githubFetch: github.network,
      ...(environmentToken ? { githubEnvironmentToken: { token: environmentToken } } : {}),
    },
  );
  controllers.push(controller);
  await controller.restore();
  return { controller, agents, github, keychain };
}

it("connects GitHub write-only and keeps the token out of snapshots and agent processes", async () => {
  const { controller, agents, github, keychain } = await fixture();
  expect(await controller.githubPage.github({ action: "status" })).toEqual({
    status: "missing",
    account: null,
    problem: null,
    // The build offers sign-in through the registered Code60 GitHub App.
    app: { slug: "code60-github-plugin" },
  });
  expect((await controller.githubPage.githubOverview()).state).toBe("not-connected");
  const connected = await controller.githubPage.github({ action: "connect", token: TOKEN });
  expect(connected).toEqual({
    status: "connected",
    account: { login: "octo", name: "Octo" },
    problem: null,
    token: { kind: "other", expiresAt: null },
    app: { slug: "code60-github-plugin" },
  });
  expect(keychain.secret()).toBe(TOKEN);
  expect(JSON.stringify(connected)).not.toContain(TOKEN);
  expect(JSON.stringify(controller.snapshot())).not.toContain(TOKEN);
  // Without an open project there is no repository, and nothing more is requested.
  const before = github.requests.length;
  expect((await controller.githubPage.githubOverview()).state).toBe("no-project");
  expect(github.requests).toHaveLength(before);

  // SEC-4.5.3: no agent process receives the token in its environment or arguments.
  await controller.providers.beginAgentSetup({ mode: "primary" });
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId, provider: "code60" }).catch(() => {});
  await controller.providers.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  expect(agents.specs.length).toBeGreaterThan(0);
  expect(JSON.stringify(agents.specs)).not.toContain(TOKEN);

  // The OpenRouter key and the GitHub token share one keychain port but not one address.
  expect(await controller.openRouterKey({ action: "status" })).toEqual({ status: "missing" });
  expect([...keychain.secrets.keys()]).toHaveLength(1);
  expect((await controller.githubPage.github({ action: "disconnect" })).status).toBe("missing");
  expect(keychain.secret()).toBeNull();
});

it("uses a token from the backend environment read-only and keeps it from snapshots, agents and the keychain", async () => {
  const { controller, agents, github, keychain } = await fixture(fakeKeychain(), TOKEN);
  const state = await controller.githubPage.github({ action: "status" });
  expect(state).toEqual({
    status: "environment",
    account: { login: "octo", name: "Octo" },
    problem: null,
    token: { kind: "other", expiresAt: null },
  });
  expect(github.requests.map((request) => request.authorization)).toEqual([`Bearer ${TOKEN}`]);
  await expect(
    controller.githubPage.github({ action: "connect", token: "replacement" }),
  ).rejects.toThrow("CODE60_GITHUB_TOKEN");
  await expect(controller.githubPage.github({ action: "disconnect" })).rejects.toThrow(
    "CODE60_GITHUB_TOKEN",
  );
  expect((await controller.githubPage.github({ action: "status" })).status).toBe("environment");
  expect((await controller.githubPage.githubOverview()).state).toBe("no-project");

  // SEC-4.5.1: held in backend memory only. SEC-4.5.2: no snapshot carries it.
  expect([...keychain.secrets.keys()]).toHaveLength(0);
  expect(JSON.stringify(state)).not.toContain(TOKEN);
  expect(JSON.stringify(controller.snapshot())).not.toContain(TOKEN);

  // SEC-4.5.3: no agent process receives it in its environment or arguments.
  await controller.providers.beginAgentSetup({ mode: "primary" });
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId, provider: "code60" }).catch(() => {});
  await controller.providers.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  expect(agents.specs.length).toBeGreaterThan(0);
  expect(JSON.stringify(agents.specs)).not.toContain(TOKEN);
});

/** A multi-project host: the real project registry, with only Git's origin read and GitHub faked. */
async function projectsFixture() {
  const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "code60-github-projects-")));
  directories.push(dir);
  const calls: string[] = [];
  let gate: Promise<void> | undefined;
  const github = fakeGithub(TOKEN, {
    "/user": () => json({ login: "octo", name: "Octo" }),
    "/repos/acme/widgets/pulls": async () => {
      await gate;
      return json([]);
    },
    "/repos/acme/widgets/issues": () => json([]),
    "/repos/acme/widgets/issues/3/comments": () => json({ id: 1 }, 201),
    "/repos/acme/api/pulls": async () => {
      await gate;
      return json([]);
    },
    "/repos/acme/api/issues": () => json([]),
  });
  const git = new FakeGit();
  const origins = new Map<string, string | null>();
  (git as CoreDeps["git"]).repoInfo = async (cwd) => ({
    topLevel: cwd,
    commonDir: join(cwd, ".git"),
  });
  (git as CoreDeps["git"]).originUrl = async (cwd) => {
    calls.push(cwd);
    return origins.get(cwd) ?? null;
  };
  const controller = new ApplicationHost(
    {
      agents: new FakeAgents(),
      fs: fs as unknown as CoreDeps["fs"],
      git,
      clock: new FakeClock(),
      processes: new FakeProcesses(),
      ownerPid: process.pid,
    },
    { XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") },
    { confirm: async () => true },
    {
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
      providerCredentials: fakeKeychain().port,
      githubFetch: github.network,
      githubEnvironmentToken: { token: TOKEN },
    },
  );
  controllers.push(controller);
  await controller.restore();
  await controller.connect(join(dir, "projects.sqlite"), true);
  const open = async (name: string, origin: string | null) => {
    const path = join(dir, name);
    await fs.mkdir(path);
    origins.set(path, origin);
    await controller.open(path);
    const opened = controller.snapshot().openProjects?.find((entry) => entry.path === path);
    if (!opened) throw new Error("Project did not open");
    return opened;
  };
  const paths = () => github.requests.map((request) => request.url.pathname);
  return {
    controller,
    dir,
    github,
    open,
    paths,
    calls,
    hold: () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

it("lists the open projects' repositories locally and merges projects that share one", async () => {
  const { controller, github, open } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const api = await open("api", "https://github.com/acme/api.git");
  const hotfix = await open("api-hotfix", "https://github.com/Acme/API");
  await open("notes", null);
  await open("mirror", "https://gitlab.com/acme/widgets.git");

  const listed = await controller.githubPage.githubRepositories();
  expect(listed).toEqual({
    databaseEpoch: controller.snapshot().databaseEpoch,
    repositories: [
      {
        repository: { owner: "acme", name: "api" },
        projects: [
          { projectId: api.id, label: "api" },
          { projectId: hotfix.id, label: "api-hotfix" },
        ],
      },
      {
        repository: { owner: "acme", name: "widgets" },
        projects: [{ projectId: widgets.id, label: "widgets" }],
      },
    ],
    otherProjects: 2,
  });
  // SEC-4.5.8: listing is local. Nothing is requested from GitHub and no path leaves the backend.
  expect(github.requests).toEqual([]);
  expect(JSON.stringify(listed)).not.toContain(tmpdir());
});

it("reads the repository of the open project a request names, not the selected one", async () => {
  const { controller, open, paths } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const api = await open("api", "https://github.com/acme/api.git");
  const databaseEpoch = controller.snapshot().databaseEpoch as number;
  // The last project opened is the selected one.
  expect(controller.snapshot().projectInstanceId).toBe(api.id);

  const named = await controller.githubPage.githubOverview({
    projectId: widgets.id,
    databaseEpoch,
  });
  expect(named).toMatchObject({ state: "ready", repository: { owner: "acme", name: "widgets" } });
  expect(paths()).toEqual(["/graphql"]);
  // Reading another project does not change the selection, and a call that names no project
  // reads none: with several projects open the selected one is never an implicit target.
  expect(controller.snapshot().projectInstanceId).toBe(api.id);
  expect(await controller.githubPage.githubOverview()).toMatchObject({
    state: "no-project",
    repository: null,
  });
  expect(await controller.githubPage.githubOverview(null)).toMatchObject({
    state: "no-project",
    repository: null,
  });
  expect(paths()).toEqual(["/graphql"]);
});

it("refuses an identity that is not a currently open project without asking GitHub", async () => {
  const { controller, github, open } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const databaseEpoch = controller.snapshot().databaseEpoch as number;
  const refused = "no longer open";
  await expect(
    controller.githubPage.githubOverview({ projectId: crypto.randomUUID(), databaseEpoch }),
  ).rejects.toThrow(refused);
  await expect(
    controller.githubPage.githubOverview({
      projectId: widgets.id,
      databaseEpoch: databaseEpoch + 1,
    }),
  ).rejects.toThrow(refused);
  const storedId = (instanceId: string) =>
    controller.snapshot().knownProjects?.find((entry) => entry.instanceId === instanceId)
      ?.id as string;
  const stored = storedId(widgets.id);
  await controller.projectAction({ type: "close", projectId: widgets.id });
  await expect(
    controller.githubPage.githubOverview({ projectId: widgets.id, databaseEpoch }),
  ).rejects.toThrow(refused);
  // A stored ID names a known project, but only an open one is read.
  await expect(
    controller.githubPage.githubOverview({ projectId: stored, databaseEpoch }),
  ).rejects.toThrow("Open this project");
  expect(github.requests).toEqual([]);
  expect((await controller.githubPage.githubRepositories()).repositories).toEqual([]);
  // Still live: a project opened afterwards is listed and readable.
  const reopened = await open("widgets-again", "git@github.com:acme/widgets.git");
  expect(reopened.id).not.toBe(widgets.id);
  expect(
    (await controller.githubPage.githubOverview({ projectId: reopened.id, databaseEpoch })).state,
  ).toBe("ready");
  // An open project is read by its stored ID as well (SEC-4.5.8).
  expect(
    (
      await controller.githubPage.githubOverview({
        projectId: storedId(reopened.id),
        databaseEpoch,
      })
    ).repository,
  ).toEqual({ owner: "acme", name: "widgets" });
});

it("discards a read whose project closes or whose database is replaced before it answers", async () => {
  const { controller, dir, open, hold } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const databaseEpoch = controller.snapshot().databaseEpoch as number;

  let release = hold();
  const closing = controller.githubPage.githubOverview({ projectId: widgets.id, databaseEpoch });
  const closed = expect(closing).rejects.toThrow("no longer open");
  await controller.projectAction({ type: "close", projectId: widgets.id });
  release();
  await closed;

  // Another repository: a second read of acme/widgets would share the first one's answer.
  const again = await open("api", "https://github.com/acme/api.git");
  release = hold();
  const replacing = controller.githubPage.githubOverview({ projectId: again.id, databaseEpoch });
  const replaced = expect(replacing).rejects.toThrow("no longer open");
  await controller.connect(join(dir, "other.sqlite"), true);
  release();
  await replaced;
  // The old identity is dead in the new database, and the registry starts empty.
  await expect(
    controller.githubPage.githubOverview({ projectId: again.id, databaseEpoch }),
  ).rejects.toThrow("no longer open");
  expect(await controller.githubPage.githubRepositories()).toEqual({
    databaseEpoch: databaseEpoch + 1,
    repositories: [],
    otherProjects: 0,
  });
});

it("writes to the repository of the open project a request names, and refuses any other", async () => {
  const { controller, open, paths } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  await open("api", "https://github.com/acme/api.git");
  const databaseEpoch = controller.snapshot().databaseEpoch as number;
  const write = { action: "comment", target: "issue", number: 3, body: "Thanks" } as const;
  expect(
    await controller.githubPage.githubWrite({ projectId: widgets.id, databaseEpoch, write }),
  ).toEqual({ done: true, problem: null, uncertain: false });
  expect(paths()).toEqual(["/repos/acme/widgets/issues/3/comments"]);
  await expect(
    controller.githubPage.githubWrite({ projectId: crypto.randomUUID(), databaseEpoch, write }),
  ).rejects.toThrow("no longer open");
  await expect(
    controller.githubPage.githubWrite({
      projectId: widgets.id,
      databaseEpoch: databaseEpoch + 1,
      write,
    }),
  ).rejects.toThrow("no longer open");
  expect(paths()).toHaveLength(1);
});
