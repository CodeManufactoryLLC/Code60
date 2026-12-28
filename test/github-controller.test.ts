import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ApplicationHost } from "../src/application/controller.js";
import { githubSignInFile } from "../src/application/github-sign-in-file.js";
import { filePreferences } from "../src/application/preferences.js";
import { openProjectDatabase } from "../src/application/projects.js";
import { loadedProjects } from "../src/bridge/index.js";
import type { CoreDeps } from "../src/core/index.js";
import { createMcpGateway } from "../src/gateway/mcp-gateway.js";
import { FakeAgents, FakeClock, FakeGit, FakeProcesses } from "./fakes.js";
import {
  fakeGithub,
  fakeKeychain,
  GITHUB_KEYCHAIN_KEY,
  issueFixture,
  json,
  pullFixture,
  readOnlyRequest,
  signedInKeychain,
  storedSignIn,
} from "./support/fake-github.js";
import { syntheticSecret } from "./support/synthetic-secrets.js";

const TOKEN = syntheticSecret("github", "sign-in", "controller", "fixture");
/** A personal access token an earlier release stored in the keychain. */
const LEGACY = syntheticSecret("github", "pat", "controller", "legacy");
const directories: string[] = [];
const controllers: ApplicationHost[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map((controller) => controller.shutdown(true)));
  await Promise.all(
    directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function fixture(
  keychain = fakeKeychain(),
  /** `container`: the backend runs in a Code60 container; `dir`: reuse a restarted one's state. */
  options: { container?: boolean; dir?: string } = {},
) {
  const dir = options.dir ?? (await fs.mkdtemp(join(tmpdir(), "code60-github-controller-")));
  if (!options.dir) directories.push(dir);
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
      mcpGateway: createMcpGateway,
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
      providerCredentials: keychain.port,
      githubFetch: github.network,
      ...(options.container ? { githubContainerStorage: true } : {}),
    },
  );
  controllers.push(controller);
  await controller.restore();
  return { controller, agents, github, keychain, dir };
}

it("keeps the GitHub sign-in write-only and out of snapshots and agent processes", async () => {
  const { controller, agents, github, keychain } = await fixture();
  expect(await controller.githubPage.github({ action: "status" })).toEqual({
    status: "missing",
    account: null,
    problem: null,
    // The build offers sign-in through the registered Code60 GitHub App.
    app: { slug: "code60-github-plugin" },
  });
  expect((await controller.githubPage.githubOverview()).state).toBe("not-connected");
  // A finished sign-in, as the device flow stores it (covered in github-sign-in.test.ts).
  keychain.secrets.set(GITHUB_KEYCHAIN_KEY, storedSignIn(TOKEN));
  const connected = await controller.githubPage.github({ action: "status" });
  expect(connected).toEqual({
    status: "connected",
    account: { login: "octo", name: "Octo" },
    problem: null,
    token: { expiresAt: null },
    app: { slug: "code60-github-plugin" },
  });
  expect(github.requests.map((request) => request.authorization)).toEqual([`Bearer ${TOKEN}`]);
  expect(JSON.stringify(connected)).not.toContain(TOKEN);
  expect(JSON.stringify(controller.snapshot())).not.toContain(TOKEN);
  // Without an open project there is no repository, and nothing more is requested.
  const before = github.requests.length;
  expect((await controller.githubPage.githubOverview()).state).toBe("no-project");
  expect(github.requests).toHaveLength(before);

  // No agent process receives the token in its environment or arguments.
  await controller.providers.beginAgentSetup({ mode: "primary" });
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId, provider: "code60" }).catch(() => {});
  await controller.providers.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  expect(agents.specs.length).toBeGreaterThan(0);
  expect(JSON.stringify(agents.specs)).not.toContain(TOKEN);

  // The OpenRouter key and the GitHub sign-in share one keychain port but not one address.
  expect(await controller.openRouterKey({ action: "status" })).toEqual({ status: "missing" });
  expect([...keychain.secrets.keys()]).toEqual([GITHUB_KEYCHAIN_KEY]);
  expect((await controller.githubPage.github({ action: "disconnect" })).status).toBe("missing");
  expect(keychain.secret()).toBeNull();
});

/** Every file under `root` whose contents name `secret`, other than the sign-in file itself. */
async function filesNaming(root: string, secret: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name === "sign-in.json") continue;
    const path = join(entry.parentPath, entry.name);
    if ((await fs.readFile(path, "utf8")).includes(secret)) found.push(path);
  }
  return found;
}

it("keeps a container's GitHub sign-in across a restart and out of snapshots, logs and agent processes", async () => {
  const first = await fixture(fakeKeychain("unavailable"), { container: true });
  expect(await first.controller.githubPage.github({ action: "status" })).toEqual({
    status: "unavailable",
    account: null,
    problem: null,
    app: { slug: "code60-github-plugin" },
    containerStorage: true,
  });
  // A finished sign-in, as the device flow keeps it with consent (github-container-sign-in.test.ts).
  const signInDirectory = join(first.dir, "state", "code60", "github");
  await githubSignInFile(signInDirectory).write({
    kind: "app",
    accessToken: TOKEN,
    expiresAt: null,
    refreshToken: null,
    refreshExpiresAt: null,
  });
  await first.controller.shutdown(true);

  const { controller, agents, github, dir } = await fixture(fakeKeychain("unavailable"), {
    container: true,
    dir: first.dir,
  });
  const connected = await controller.githubPage.github({ action: "status" });
  expect(connected).toMatchObject({
    status: "container",
    account: { login: "octo", name: "Octo" },
    problem: null,
  });
  expect(github.requests.map((request) => request.authorization)).toEqual([`Bearer ${TOKEN}`]);
  expect(JSON.stringify(connected)).not.toContain(TOKEN);
  expect(JSON.stringify(controller.snapshot())).not.toContain(TOKEN);
  // No agent process receives the token in its environment or arguments.
  await controller.providers.beginAgentSetup({ mode: "primary" });
  const sessionId = controller.snapshot().agentSetup?.session?.id ?? "";
  await controller.providers.attemptAgentSetup({ sessionId, provider: "claude" }).catch(() => {});
  expect(agents.specs.length).toBeGreaterThan(0);
  expect(JSON.stringify(agents.specs)).not.toContain(TOKEN);
  // Diagnostics, preferences and configuration under the state and config homes never hold it.
  expect(await filesNaming(dir, TOKEN)).toEqual([]);

  expect((await controller.githubPage.github({ action: "disconnect" })).status).toBe("unavailable");
  await expect(fs.lstat(join(signInDirectory, "sign-in.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("ignores a container sign-in file outside a Code60 container", async () => {
  const { controller, github, dir } = await fixture(fakeKeychain("unavailable"));
  await githubSignInFile(join(dir, "state", "code60", "github")).write({
    kind: "app",
    accessToken: TOKEN,
    expiresAt: null,
    refreshToken: null,
    refreshExpiresAt: null,
  });
  expect(await controller.githubPage.github({ action: "status" })).toEqual({
    status: "unavailable",
    account: null,
    problem: null,
    app: { slug: "code60-github-plugin" },
  });
  await expect(
    controller.githubPage.github({ action: "sign-in", container: true }),
  ).rejects.toThrow("not running in its container");
  expect(github.requests).toEqual([]);
});

it("never sends a personal access token an earlier release stored, and asks to sign in again", async () => {
  const keychain = fakeKeychain();
  keychain.secrets.set(GITHUB_KEYCHAIN_KEY, LEGACY);
  const { controller, github } = await fixture(keychain);
  const state = await controller.githubPage.github({ action: "status" });
  expect(state).toEqual({
    status: "connected",
    account: null,
    problem: "unauthorized",
    app: { slug: "code60-github-plugin" },
  });
  expect((await controller.githubPage.githubOverview()).state).toBe("not-connected");
  expect(github.requests).toEqual([]);
  // No snapshot carries it.
  expect(JSON.stringify(state)).not.toContain(LEGACY);
  expect(JSON.stringify(controller.snapshot())).not.toContain(LEGACY);
  // Disconnecting removes it from the keychain.
  expect((await controller.githubPage.github({ action: "disconnect" })).status).toBe("missing");
  expect(keychain.secret()).toBeNull();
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
    "/repos/acme/widgets/issues/3": () => json(issueFixture(3, { body: "Steps to reproduce" })),
    "/repos/acme/api/pulls": async () => {
      await gate;
      return json([]);
    },
    "/repos/acme/api/issues": () => json([]),
    "/repos/acme/gated/pulls": async () => {
      await gate;
      return json([]);
    },
    "/repos/acme/gated/issues": () => json([]),
  });
  const git = new FakeGit();
  const origins = new Map<string, string | null>();
  (git as CoreDeps["git"]).repoInfo = async (cwd) => ({
    topLevel: cwd,
    commonDir: join(cwd, ".git"),
  });
  (git as CoreDeps["git"]).originUrl = async (cwd) => {
    calls.push(cwd);
    // As Git does, a folder that is gone cannot be read.
    await fs.access(cwd);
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
      mcpGateway: createMcpGateway,
      preferences: filePreferences(join(dir, "state", "desktop.json")),
      openDatabase: vi.fn(openProjectDatabase),
      detectAgent: vi.fn(async () => {}),
      providerCredentials: signedInKeychain(TOKEN).port,
      githubFetch: github.network,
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
    const opened = loadedProjects(controller.snapshot()).find((entry) => entry.path === path);
    if (!opened) throw new Error("Project did not open");
    return opened;
  };
  const paths = () => github.requests.map((request) => request.url.pathname);
  return {
    controller,
    dir,
    github,
    open,
    origins,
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

/** The stored ID the database keeps for the project whose runtime is `instanceId`. */
const storedIdOf = (controller: ApplicationHost, instanceId: string) => {
  const id = controller
    .snapshot()
    .knownProjects?.find((entry) => entry.instanceId === instanceId)?.id;
  if (!id) throw new Error("Project is not stored");
  return id;
};

it("lists every known project's repository locally, loaded or not, and merges projects that share one", async () => {
  const { controller, github, open } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const api = await open("api", "https://github.com/acme/api.git");
  const hotfix = await open("api-hotfix", "https://github.com/Acme/API");
  const notes = await open("notes", null);
  await open("mirror", "https://gitlab.com/acme/widgets.git");
  const [widgetsId, apiId, hotfixId, notesId] = [widgets, api, hotfix, notes].map((project) =>
    storedIdOf(controller, project.id),
  );
  // Stored but not loaded: still listed, by its stored ID, and not loaded by the listing.
  await controller.unloadProject(hotfix.id);

  const listed = await controller.githubPage.githubRepositories();
  expect(listed).toEqual({
    databaseEpoch: controller.snapshot().databaseEpoch,
    repositories: [
      {
        repository: { owner: "acme", name: "api" },
        projects: [
          { projectId: apiId, label: "api" },
          { projectId: hotfixId, label: "api-hotfix" },
        ],
      },
      {
        repository: { owner: "acme", name: "widgets" },
        projects: [{ projectId: widgetsId, label: "widgets" }],
      },
    ],
    otherProjects: 2,
    // The mirror has a remote on another host, which is not the same as none.
    noRemote: [notesId],
  });
  // Listing is local. Nothing is requested from GitHub and no path leaves the backend.
  expect(github.requests).toEqual([]);
  expect(JSON.stringify(listed)).not.toContain(tmpdir());
  expect(loadedProjects(controller.snapshot()).map((project) => project.path)).not.toContain(
    hotfix.path,
  );
});

it("reads the repository of the open project a request names, not the one opened last", async () => {
  const { controller, open, paths } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const api = await open("api", "https://github.com/acme/api.git");
  const databaseEpoch = controller.snapshot().databaseEpoch as number;
  expect(api.id).not.toBe(widgets.id);

  const named = await controller.githubPage.githubOverview({
    projectId: widgets.id,
    databaseEpoch,
  });
  expect(named).toMatchObject({ state: "ready", repository: { owner: "acme", name: "widgets" } });
  expect(paths()).toEqual(["/graphql"]);
  // A call that names no project reads none: with several projects open, none is an implicit
  // target.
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

it("refuses an identity that is not a known project without asking GitHub, and reads an unloaded one", async () => {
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
  await controller.unloadProject(widgets.id);
  // The runtime ID ended with the runtime.
  await expect(
    controller.githubPage.githubOverview({ projectId: widgets.id, databaseEpoch }),
  ).rejects.toThrow(refused);
  expect(github.requests).toEqual([]);
  // A stored ID names a known project, loaded or not: it is read from its stored folder and is
  // not loaded for it.
  expect(
    await controller.githubPage.githubOverview({ projectId: stored, databaseEpoch }),
  ).toMatchObject({ state: "ready", repository: { owner: "acme", name: "widgets" } });
  expect(loadedProjects(controller.snapshot())).toEqual([]);
  expect((await controller.githubPage.githubRepositories()).repositories).toEqual([
    {
      repository: { owner: "acme", name: "widgets" },
      projects: [{ projectId: stored, label: "widgets" }],
    },
  ]);
  // Still live: a project opened afterwards is listed and readable.
  const reopened = await open("widgets-again", "git@github.com:acme/widgets.git");
  expect(reopened.id).not.toBe(widgets.id);
  expect(
    (await controller.githubPage.githubOverview({ projectId: reopened.id, databaseEpoch })).state,
  ).toBe("ready");
  // An open project is read by its stored ID as well.
  expect(
    (
      await controller.githubPage.githubOverview({
        projectId: storedId(reopened.id),
        databaseEpoch,
      })
    ).repository,
  ).toEqual({ owner: "acme", name: "widgets" });
});

it("discards a read whose project is forgotten or whose database is replaced before it answers", async () => {
  const { controller, dir, open, hold } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const stored = storedIdOf(controller, widgets.id);
  const databaseEpoch = controller.snapshot().databaseEpoch as number;

  // Unloading changes nothing for a read by stored ID: the project and its folder are still known.
  let release = hold();
  const unloading = controller.githubPage.githubOverview({ projectId: stored, databaseEpoch });
  await controller.unloadProject(widgets.id);
  release();
  expect((await unloading).state).toBe("ready");

  // Another repository: a second read of acme/widgets would share the first one's answer.
  const tools = await open("tools", "https://github.com/acme/api.git");
  release = hold();
  const forgetting = controller.githubPage.githubOverview({
    projectId: storedIdOf(controller, tools.id),
    databaseEpoch,
  });
  const forgotten = expect(forgetting).rejects.toThrow("no longer open");
  await controller.projectAction({ type: "remove", projectId: tools.id });
  release();
  await forgotten;

  // A repository not read yet, for the same reason.
  const again = await open("gated", "https://github.com/acme/gated.git");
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
    noRemote: [],
  });
});

it("reads known projects by stored ID whether or not they are open, each on its own", async () => {
  const { controller, dir, github, open, calls } = await projectsFixture();
  const merged = "2026-11-06T10:00:00Z";
  github.state.routes["/repos/acme/widgets/pulls"] = ({ url }) =>
    json(
      url.searchParams.get("state") === "closed"
        ? [pullFixture(7, { merged_at: merged }), pullFixture(8, { merged_at: null })]
        : [pullFixture(1)],
    );
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const missing = await open("missing", "https://github.com/acme/missing.git");
  const notes = await open("notes", null);
  const ids = [widgets, missing, notes].map((project) => storedIdOf(controller, project.id));
  // Not open in any window: the read neither needs nor loads its runtime.
  await controller.unloadProject(widgets.id);
  expect(loadedProjects(controller.snapshot()).map((project) => project.id)).not.toContain(
    widgets.id,
  );
  const databaseEpoch = controller.snapshot().databaseEpoch as number;
  const unknown = crypto.randomUUID();

  const read = await controller.githubPage.githubProjects({
    projectIds: [...ids, unknown],
    databaseEpoch,
  });
  expect(read.databaseEpoch).toBe(databaseEpoch);
  expect(read.projects.map(({ projectId, state, problem }) => [projectId, state, problem])).toEqual(
    [
      [ids[0], "ready", null],
      [ids[1], "failed", "not-found"],
      [ids[2], "no-remote", null],
      [unknown, "no-project", null],
    ],
  );
  expect(read.projects[0]).toMatchObject({
    repository: { owner: "acme", name: "widgets" },
    pullRequests: [expect.objectContaining({ number: 1 })],
    mergedPullRequests: [expect.objectContaining({ number: 7, mergedAt: merged })],
  });
  expect(loadedProjects(controller.snapshot()).map((project) => project.id)).not.toContain(
    widgets.id,
  );
  // The folders came from the database; none leaves the backend, and nothing is changed.
  expect(calls).toContain(join(dir, "widgets"));
  expect(JSON.stringify(read)).not.toContain(tmpdir());
  expect(github.requests.every(readOnlyRequest)).toBe(true);

  // A stale epoch is refused before anything is read.
  const sent = github.requests.length;
  await expect(
    controller.githubPage.githubProjects({ projectIds: ids, databaseEpoch: databaseEpoch + 1 }),
  ).rejects.toThrow("Could not read these projects from GitHub.");
  expect(github.requests).toHaveLength(sent);
});

it("discards what it read for a project forgotten, or a database replaced, during the read", async () => {
  const { controller, dir, github, open, hold } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const api = await open("api", "https://github.com/acme/api.git");
  const ids = [widgets, api].map((project) => storedIdOf(controller, project.id));
  const databaseEpoch = controller.snapshot().databaseEpoch as number;

  const release = hold();
  const forgetting = controller.githubPage.githubProjects({ projectIds: ids, databaseEpoch });
  await controller.projectAction({ type: "remove", projectId: widgets.id });
  release();
  const forgotten = await forgetting;
  expect(forgotten.projects).toEqual([
    {
      projectId: ids[0],
      state: "no-project",
      problem: null,
      repository: null,
      pullRequests: [],
      mergedPullRequests: [],
      issues: [],
      checkedAt: expect.any(Number),
    },
    expect.objectContaining({ projectId: ids[1], state: "ready" }),
  ]);

  // A repository not read yet: a second read of acme/api would share the first one's answer.
  let reopen = () => {};
  const gate = new Promise<void>((resolve) => {
    reopen = resolve;
  });
  github.state.routes["/repos/acme/tools/pulls"] = async () => {
    await gate;
    return json([]);
  };
  github.state.routes["/repos/acme/tools/issues"] = () => json([]);
  const tools = await open("tools", "https://github.com/acme/tools.git");
  const replacing = controller.githubPage.githubProjects({
    projectIds: [storedIdOf(controller, tools.id)],
    databaseEpoch,
  });
  const replaced = expect(replacing).rejects.toThrow("The database changed");
  await controller.connect(join(dir, "other.sqlite"), true);
  reopen();
  await replaced;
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
  // A stored project that is not loaded is written to by its stored ID, without loading it.
  const stored = storedIdOf(controller, widgets.id);
  await controller.unloadProject(widgets.id);
  expect(
    await controller.githubPage.githubWrite({ projectId: stored, databaseEpoch, write }),
  ).toEqual({ done: true, problem: null, uncertain: false });
  expect(paths()).toEqual([
    "/repos/acme/widgets/issues/3/comments",
    "/repos/acme/widgets/issues/3/comments",
  ]);
  expect(loadedProjects(controller.snapshot()).map((project) => project.path)).not.toContain(
    widgets.path,
  );
});

it("counts a stored project whose folder is gone among the projects without a repository", async () => {
  const { controller, dir, open } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const gone = await open("gone", "https://github.com/acme/api.git");
  await controller.unloadProject(gone.id);
  await fs.rm(join(dir, "gone"), { recursive: true });
  const listed = await controller.githubPage.githubRepositories();
  expect(listed.repositories).toEqual([
    {
      repository: { owner: "acme", name: "widgets" },
      projects: [{ projectId: storedIdOf(controller, widgets.id), label: "widgets" }],
    },
  ]);
});

it("offers a project once when its stored path is a symlink to the folder it loads from", async () => {
  const { controller, dir, open, origins } = await projectsFixture();
  const widgets = await open("widgets", "git@github.com:acme/widgets.git");
  const stored = storedIdOf(controller, widgets.id);
  await controller.unloadProject(widgets.id);
  // The stored folder moves and a symlink takes its place: loading it loads the real folder,
  // which the database then stores as well.
  const real = join(dir, "widgets-real");
  await fs.rename(widgets.path, real);
  await fs.symlink(real, widgets.path);
  origins.set(real, "git@github.com:acme/widgets.git");
  await controller.open(widgets.path);
  expect(controller.snapshot().knownProjects?.map((project) => project.path)).toEqual([
    widgets.path,
    real,
  ]);
  const listed = await controller.githubPage.githubRepositories();
  // One project, under the stored ID it had before it loaded.
  expect(listed.repositories).toEqual([
    {
      repository: { owner: "acme", name: "widgets" },
      projects: [{ projectId: stored, label: "widgets-real" }],
    },
  ]);
  expect(listed.otherProjects).toBe(0);
});
