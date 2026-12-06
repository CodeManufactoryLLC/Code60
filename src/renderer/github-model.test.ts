import { expect, it } from "vitest";
import type {
  GithubConnectionAction,
  GithubConnectionState,
  GithubOverview,
  GithubOverviewRequest,
  GithubRepositories,
  GithubSignIn,
  GithubWrite,
  GithubWriteRequest,
  GithubWriteResult,
} from "../bridge/index.js";
import {
  createGithubModel,
  type GithubView,
  githubCanRead,
  githubHasToken,
  githubNeedsMemory,
  githubReadOnly,
  githubRepositoryKey,
  githubRepositoryLabel,
  githubTokenExpiring,
  githubWriteNotice,
  initialGithubView,
  resolveGithubRepository,
} from "./github-model.js";

const state = (
  status: GithubConnectionState["status"],
  account: GithubConnectionState["account"] = null,
  problem: GithubConnectionState["problem"] = null,
): GithubConnectionState => ({ status, account, problem });

const WIDGETS = "11111111-1111-4111-8111-111111111111";
const API = "22222222-2222-4222-8222-222222222222";
const HOTFIX = "33333333-3333-4333-8333-333333333333";
const twoRepositories = (): GithubRepositories => ({
  databaseEpoch: 3,
  repositories: [
    {
      repository: { owner: "acme", name: "api" },
      projects: [
        { projectId: API, label: "api" },
        { projectId: HOTFIX, label: "api-hotfix" },
      ],
    },
    {
      repository: { owner: "acme", name: "Widgets" },
      projects: [{ projectId: WIDGETS, label: "widgets" }],
    },
  ],
  otherProjects: 1,
});
const ready = (
  owner: string,
  name: string,
  extra: Partial<GithubOverview> = {},
): GithubOverview => ({
  state: "ready",
  problem: null,
  repository: { owner, name },
  pullRequests: [],
  issues: [],
  checkedAt: 5,
  ...extra,
});

/** A backend stand-in that keeps real connection state, so the model is driven end to end. */
function backend(
  options: {
    status?: GithubConnectionState["status"];
    repositories?: GithubRepositories;
    listing?: boolean;
  } = {},
) {
  const calls: unknown[] = [];
  const fail = { connection: "", list: "", overview: [] as string[] };
  const world = {
    status: options.status ?? ("connected" as GithubConnectionState["status"]),
    problem: null as GithubConnectionState["problem"],
    signIn: undefined as GithubSignIn | undefined,
    repositories: options.repositories ?? twoRepositories(),
    /** Answers for the next overview reads, before the default; a function gates a reply. */
    overviews: [] as (GithubOverview | (() => Promise<GithubOverview>))[],
    /** Answers for the next writes, before success; an Error is thrown, a function gates. */
    writes: [] as (GithubWriteResult | Error | (() => Promise<GithubWriteResult>))[],
  };
  const stored = () =>
    world.status === "connected" || world.status === "temporary" || world.status === "environment";
  const api = {
    github: async (action: GithubConnectionAction) => {
      calls.push(action);
      if (fail.connection) throw new Error(fail.connection);
      if (action.action === "connect") {
        world.status = action.temporary ? "temporary" : "connected";
        world.problem = null;
      }
      if (action.action === "disconnect")
        world.status = options.status === "unavailable" ? "unavailable" : "missing";
      if (action.action === "sign-in")
        world.signIn = {
          state: "waiting",
          userCode: "WDJB-MJHT",
          expiresAt: "2026-12-05T12:15:00Z",
        };
      if (action.action === "cancel-sign-in") world.signIn = undefined;
      return {
        ...state(world.status, stored() ? { login: "octo", name: null } : null, world.problem),
        ...(world.signIn ? { signIn: world.signIn } : {}),
      };
    },
    ...(options.listing === false
      ? {}
      : {
          githubRepositories: async () => {
            calls.push("repositories");
            if (fail.list) throw new Error(fail.list);
            return structuredClone(world.repositories);
          },
        }),
    githubOverview: async (request?: GithubOverviewRequest) => {
      calls.push(
        request ? { overview: request.projectId, epoch: request.databaseEpoch } : "overview",
      );
      const failure = fail.overview.shift();
      if (failure) throw new Error(failure);
      const next = world.overviews.shift();
      if (typeof next === "function") return next();
      if (next) return next;
      const target = world.repositories.repositories.find((entry) =>
        entry.projects.some((project) => project.projectId === request?.projectId),
      );
      return target
        ? ready(target.repository.owner, target.repository.name)
        : ready("acme", "selected");
    },
    githubWrite: async (request: GithubWriteRequest): Promise<GithubWriteResult> => {
      calls.push({
        write: request.write,
        project: request.projectId,
        epoch: request.databaseEpoch,
      });
      const next = world.writes.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next();
      return next ?? { done: true, problem: null, uncertain: false };
    },
  };
  const views: GithubView[] = [];
  const model = createGithubModel(api, (view) => views.push(view));
  const reads = () =>
    calls.filter((call) => typeof call === "object" && call !== null && "overview" in call);
  return {
    api,
    calls,
    fail,
    world,
    views,
    model,
    reads,
    last: () => views.at(-1) ?? initialGithubView,
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const gate = <Value>(value: Value) => {
  let release = () => {};
  const held = new Promise<Value>((resolve) => {
    release = () => resolve(value);
  });
  return { reply: () => held, release: () => release() };
};

it("knows which states hold a token, which can read, and which need memory consent", () => {
  expect(githubHasToken("loading")).toBe(false);
  expect(githubHasToken("failed")).toBe(false);
  expect(githubHasToken(state("missing"))).toBe(false);
  for (const status of ["connected", "temporary", "environment"] as const) {
    expect(githubHasToken(state(status))).toBe(true);
    expect(githubCanRead(state(status))).toBe(true);
    // A rejected token is still stored, so it can be replaced or removed, but nothing is read.
    expect(githubHasToken(state(status, null, "unauthorized"))).toBe(true);
    expect(githubCanRead(state(status, null, "unauthorized"))).toBe(false);
  }
  expect(githubCanRead(state("missing"))).toBe(false);
  expect(githubCanRead("loading")).toBe(false);
  expect(githubNeedsMemory(state("connected"))).toBe(false);
  expect(githubNeedsMemory(state("missing"))).toBe(false);
  expect(githubNeedsMemory(state("environment"))).toBe(false);
  expect(githubNeedsMemory("loading")).toBe(false);
  for (const status of ["locked", "unavailable", "temporary"] as const)
    expect(githubNeedsMemory(state(status))).toBe(true);
  expect(githubReadOnly(state("environment"))).toBe(true);
  for (const other of ["loading", "failed", state("connected"), state("missing")] as const)
    expect(githubReadOnly(other)).toBe(false);
});

it("names a repository's projects only when that adds something", () => {
  const [api, widgets] = twoRepositories().repositories;
  if (!api || !widgets) throw new Error("Missing fixture");
  expect(githubRepositoryKey(widgets.repository)).toBe("acme/widgets");
  // One project named after its repository, whatever the case: the name alone.
  expect(githubRepositoryLabel(widgets)).toBe("acme/Widgets");
  expect(githubRepositoryLabel(api)).toBe("acme/api (api, api-hotfix)");
  expect(
    githubRepositoryLabel({ ...widgets, projects: [{ projectId: WIDGETS, label: "checkout" }] }),
  ).toBe("acme/Widgets (checkout)");
  expect(
    githubRepositoryLabel({
      ...api,
      projects: ["a", "b", "c", "d", "e"].map((label) => ({ projectId: label, label })),
    }),
  ).toBe("acme/api (a, b, c and 2 more)");
  expect(githubRepositoryLabel({ ...api, projects: [] })).toBe("acme/api");
});

it("resolves the page's pick, then the sidebar's project, then the first repository", () => {
  const list = twoRepositories();
  const name = (choice: { chosen: string | null; selectedProjectId: string | null }) =>
    resolveGithubRepository(list, choice)?.repository.name ?? null;
  expect(name({ chosen: "acme/widgets", selectedProjectId: API })).toBe("Widgets");
  expect(name({ chosen: null, selectedProjectId: WIDGETS })).toBe("Widgets");
  expect(name({ chosen: null, selectedProjectId: HOTFIX })).toBe("api");
  // A pick that is no longer open falls back; so does a sidebar project without a repository.
  expect(name({ chosen: "acme/gone", selectedProjectId: WIDGETS })).toBe("Widgets");
  expect(name({ chosen: null, selectedProjectId: "other" })).toBe("api");
  expect(name({ chosen: null, selectedProjectId: null })).toBe("api");
  expect(
    resolveGithubRepository(
      { ...list, repositories: [] },
      { chosen: null, selectedProjectId: API },
    ),
  ).toBeNull();
});

it("loads the status without listing or reading anything while no token is stored", async () => {
  const { model, calls, last } = backend({ status: "missing" });
  await model.load({ selectedProjectId: WIDGETS });
  expect(calls).toEqual([{ action: "status" }]);
  expect(last()).toMatchObject({
    connection: { status: "missing" },
    repositories: null,
    overview: null,
    refreshing: false,
  });
});

it("reads the sidebar project's repository by opaque identity", async () => {
  const { model, calls, last } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  expect(calls).toEqual([{ action: "status" }, "repositories", { overview: WIDGETS, epoch: 3 }]);
  expect(last()).toMatchObject({
    selected: "acme/widgets",
    overview: { state: "ready", repository: { name: "Widgets" } },
    refreshing: false,
    error: "",
  });
  // Nothing but an opaque project identity and the database epoch names what to read.
  expect(JSON.stringify(calls)).not.toMatch(/acme|widgets|\//i);
});

it("reads a shared repository through the sidebar's project when it is one of them", async () => {
  const hotfix = backend();
  await hotfix.model.load({ selectedProjectId: HOTFIX });
  expect(hotfix.reads()).toEqual([{ overview: HOTFIX, epoch: 3 }]);
  expect(hotfix.last().selected).toBe("acme/api");

  // Otherwise through the first project that shares it.
  const other = backend();
  await other.model.load({ selectedProjectId: WIDGETS });
  await other.model.select("acme/api");
  expect(other.reads().at(-1)).toEqual({ overview: API, epoch: 3 });
});

it("keeps a pick while the sidebar stays put, and follows the sidebar when it moves", async () => {
  const { model, reads, last, world } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  await model.select("acme/api");
  expect(last()).toMatchObject({ selected: "acme/api", overview: { repository: { name: "api" } } });

  // Leaving and returning to the page, or a project opening, keeps the pick.
  model.dispose();
  await model.load({ selectedProjectId: WIDGETS });
  expect(last().selected).toBe("acme/api");
  expect(reads().at(-1)).toEqual({ overview: API, epoch: 3 });

  // The most recent signal wins: selecting another project in the sidebar moves the page.
  await model.load({ selectedProjectId: HOTFIX });
  expect(last().selected).toBe("acme/api");
  await model.load({ selectedProjectId: WIDGETS });
  expect(last().selected).toBe("acme/widgets");
  expect(reads().at(-1)).toEqual({ overview: WIDGETS, epoch: 3 });

  // A pick whose projects have all closed falls back to the sidebar's repository.
  await model.select("acme/api");
  world.repositories = {
    ...twoRepositories(),
    repositories: twoRepositories().repositories.slice(1),
  };
  await model.load({ selectedProjectId: WIDGETS });
  expect(last()).toMatchObject({ selected: "acme/widgets", overview: { state: "ready" } });
  // An unknown key, or the one already on show, reads nothing.
  const before = reads().length;
  await model.select("acme/api");
  await model.select("acme/widgets");
  expect(reads()).toHaveLength(before);
});

it("drops a reply that a newer pick or a hidden page has superseded", async () => {
  const { model, world, views, last } = backend();
  const slow = gate(ready("acme", "Widgets", { checkedAt: 1 }));
  world.overviews.push(slow.reply);
  const loading = model.load({ selectedProjectId: WIDGETS });
  await settle();
  expect(last()).toMatchObject({ selected: "acme/widgets", refreshing: true });
  await model.select("acme/api");
  expect(last()).toMatchObject({ selected: "acme/api", overview: { repository: { name: "api" } } });
  slow.release();
  await loading;
  // The widgets reply arrived after the pick moved on: it never shows under the wrong name.
  expect(last()).toMatchObject({ selected: "acme/api", overview: { repository: { name: "api" } } });

  const hidden = gate(ready("acme", "api", { checkedAt: 2 }));
  world.overviews.push(hidden.reply);
  const refreshing = model.refresh();
  await settle();
  model.dispose();
  const published = views.length;
  hidden.release();
  await refreshing;
  expect(views).toHaveLength(published);
  // Returning to the page reads again and is not left looking busy.
  await model.load({ selectedProjectId: WIDGETS });
  expect(last()).toMatchObject({ refreshing: false, overview: { checkedAt: 5 } });
});

it("reads nothing with a rejected token, and rechecks the connection on Refresh", async () => {
  const { model, calls, world, last } = backend();
  world.problem = "unauthorized";
  await model.load({ selectedProjectId: WIDGETS });
  expect(calls).toEqual([{ action: "status" }]);
  expect(last()).toMatchObject({ connection: { problem: "unauthorized" }, overview: null });
  await model.refresh();
  expect(calls).toEqual([{ action: "status" }, { action: "status" }]);
  // Once the token works again, Refresh reads the repository.
  world.problem = null;
  await model.refresh();
  expect(calls.slice(2)).toEqual([
    { action: "status" },
    "repositories",
    { overview: WIDGETS, epoch: 3 },
  ]);
  expect(last()).toMatchObject({ connection: { problem: null }, overview: { state: "ready" } });
});

it("rechecks the connection when a read reports the token gone or rejected", async () => {
  for (const reply of [
    { ...ready("acme", "Widgets"), state: "not-connected", repository: null },
    { ...ready("acme", "Widgets"), state: "failed", problem: "unauthorized" },
  ] satisfies GithubOverview[]) {
    const { model, calls, world, last } = backend();
    await model.load({ selectedProjectId: WIDGETS });
    world.overviews.push(reply);
    world.problem = "unauthorized";
    await model.refresh();
    expect(calls.at(-1)).toEqual({ action: "status" });
    expect(last()).toMatchObject({
      connection: { problem: "unauthorized" },
      overview: null,
      refreshing: false,
    });
  }
  // Any other failure stays a repository problem.
  const { model, calls, world, last } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  world.overviews.push({ ...ready("acme", "Widgets"), state: "failed", problem: "rate-limited" });
  await model.refresh();
  expect(calls.at(-1)).toEqual({ overview: WIDGETS, epoch: 3 });
  expect(last()).toMatchObject({ overview: { state: "failed", problem: "rate-limited" } });
});

it("lists again once when the project it read has gone stale, then reports the failure", async () => {
  const { model, calls, fail, world, last } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  // The project was closed and reopened: its identity changed since the listing.
  const reopened = "44444444-4444-4444-8444-444444444444";
  fail.overview.push("This project or database instance is no longer open");
  world.repositories = {
    databaseEpoch: 4,
    repositories: [
      {
        repository: { owner: "acme", name: "Widgets" },
        projects: [{ projectId: reopened, label: "widgets" }],
      },
    ],
    otherProjects: 0,
  };
  const start = calls.length;
  await model.refresh();
  expect(calls.slice(start)).toEqual([
    "repositories",
    { overview: reopened, epoch: 4 },
    "repositories",
    { overview: reopened, epoch: 4 },
  ]);
  expect(last()).toMatchObject({ overview: { state: "ready" }, error: "", refreshing: false });

  // A second failure in a row is shown, not retried forever.
  fail.overview.push("still closed.", "still closed.");
  const again = calls.length;
  await model.refresh();
  expect(calls.slice(again)).toHaveLength(4);
  expect(last()).toMatchObject({ overview: null, error: "Still closed.", refreshing: false });

  // A remote that changed since the listing is also listed again, once.
  world.overviews.push(
    { ...ready("acme", "Widgets"), state: "no-remote", repository: null },
    { ...ready("acme", "Widgets"), state: "not-github", repository: null },
  );
  const changed = calls.length;
  await model.refresh();
  expect(calls.slice(changed)).toHaveLength(4);
  expect(last()).toMatchObject({ overview: { state: "not-github" }, error: "" });
});

it("reads nothing when projects are open but none has a GitHub repository", async () => {
  const { model, calls, last } = backend({
    repositories: { databaseEpoch: 3, repositories: [], otherProjects: 2 },
  });
  await model.load({ selectedProjectId: WIDGETS });
  expect(calls).toEqual([{ action: "status" }, "repositories"]);
  expect(last()).toMatchObject({ selected: null, overview: null, refreshing: false, error: "" });
});

it("reads the selected project when nothing is listed, or the backend cannot list", async () => {
  const none = backend({ repositories: { databaseEpoch: 3, repositories: [], otherProjects: 0 } });
  none.world.overviews.push({ ...ready("acme", "x"), state: "no-project", repository: null });
  await none.model.load({ selectedProjectId: null });
  expect(none.calls).toEqual([{ action: "status" }, "repositories", "overview"]);
  expect(none.last()).toMatchObject({ overview: { state: "no-project" }, selected: null });

  const older = backend({ listing: false });
  await older.model.load({ selectedProjectId: WIDGETS });
  expect(older.calls).toEqual([{ action: "status" }, "overview"]);
  expect(older.last()).toMatchObject({ repositories: null, overview: { state: "ready" } });
});

it("shows why the open projects could not be listed, and lists again on Refresh", async () => {
  const { model, calls, fail, last } = backend();
  fail.list = "listing failed.";
  await model.load({ selectedProjectId: WIDGETS });
  expect(calls).toEqual([{ action: "status" }, "repositories"]);
  expect(last()).toMatchObject({
    listError: "Listing failed.",
    repositories: null,
    overview: null,
    refreshing: false,
  });
  fail.list = "";
  await model.refresh();
  expect(last()).toMatchObject({
    listError: "",
    selected: "acme/widgets",
    overview: { state: "ready" },
  });
});

it("connects with a trimmed token, reads the repository, then disconnects and clears it", async () => {
  const { model, calls, last } = backend({ status: "missing" });
  await model.load({ selectedProjectId: WIDGETS });
  expect(await model.connect("   ")).toBe(false);
  expect(await model.connect("  token-text ")).toBe(true);
  expect(calls.slice(1)).toEqual([
    { action: "connect", token: "token-text" },
    "repositories",
    { overview: WIDGETS, epoch: 3 },
  ]);
  expect(last()).toMatchObject({
    connection: { status: "connected", account: { login: "octo" } },
    selected: "acme/widgets",
    overview: { state: "ready" },
    pending: false,
    refreshing: false,
    changeError: "",
  });
  expect(await model.disconnect()).toBe(true);
  expect(calls.at(-1)).toEqual({ action: "disconnect" });
  expect(last()).toMatchObject({
    connection: { status: "missing" },
    repositories: null,
    selected: null,
    overview: null,
  });
});

it("sends memory consent only when the backend reported no usable keychain", async () => {
  const { model, calls, last } = backend({ status: "unavailable" });
  await model.load();
  expect(await model.connect("token-text")).toBe(true);
  expect(calls[1]).toEqual({ action: "connect", token: "token-text", temporary: true });
  expect(last().connection).toMatchObject({ status: "temporary" });
});

it("keeps the connection and reports the backend's message when a change fails", async () => {
  const { model, fail, last } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  fail.connection = "GitHub rejected the token.";
  expect(await model.connect("replacement")).toBe(false);
  expect(last()).toMatchObject({
    connection: { status: "connected" },
    overview: { state: "ready" },
    changeError: "GitHub rejected the token.",
    pending: false,
  });
  // The next change clears the message; the page is still live.
  fail.connection = "";
  expect(await model.connect("replacement")).toBe(true);
  expect(last()).toMatchObject({ changeError: "", overview: { state: "ready" } });
});

it("reads the repository with an environment token but never sends a change the backend refuses", async () => {
  const { model, calls, last } = backend({ status: "environment" });
  await model.load({ selectedProjectId: WIDGETS });
  const loaded = [{ action: "status" }, "repositories", { overview: WIDGETS, epoch: 3 }];
  expect(calls).toEqual(loaded);
  expect(await model.connect("typed-anyway")).toBe(false);
  expect(await model.disconnect()).toBe(false);
  expect(calls).toEqual(loaded);
  expect(last()).toMatchObject({ connection: { status: "environment" }, pending: false });
  // Still live: a refresh reads the repository again.
  await model.refresh();
  expect(calls.at(-1)).toEqual({ overview: WIDGETS, epoch: 3 });
});

it("never sends a change before the status is known, or two at once", async () => {
  const { model, calls } = backend({ status: "missing" });
  expect(await model.connect("early")).toBe(false);
  expect(calls).toEqual([]);
  await model.load();
  const [first, second] = await Promise.all([model.connect("one"), model.connect("two")]);
  expect([first, second]).toEqual([true, false]);
  expect(
    calls.filter((call) => typeof call === "object" && call !== null && "action" in call),
  ).toEqual([{ action: "status" }, { action: "connect", token: "one" }]);
});

it("reports a failed status request and an API without GitHub as failed, and retries on Refresh", async () => {
  const { model, fail, calls, last } = backend();
  fail.connection = "offline";
  await model.load({ selectedProjectId: WIDGETS });
  expect(last().connection).toBe("failed");
  fail.connection = "";
  await model.refresh();
  expect(calls.at(-1)).toEqual({ overview: WIDGETS, epoch: 3 });
  expect(last()).toMatchObject({
    connection: { status: "connected" },
    overview: { state: "ready" },
  });

  const views: GithubView[] = [];
  const bare = createGithubModel({}, (view) => views.push(view));
  await bare.load();
  expect(views.at(-1)?.connection).toBe("failed");
});

it("stops publishing after dispose and publishes again after the next load", async () => {
  const { model, views } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  const count = views.length;
  model.dispose();
  await model.refresh();
  expect(views).toHaveLength(count);
  await model.load({ selectedProjectId: WIDGETS });
  expect(views.length).toBeGreaterThan(count);
  expect(views.at(-1)).toMatchObject({ overview: { state: "ready" }, refreshing: false });
});

it("polls the open project quietly: no progress, new data replaces old", async () => {
  const { model, calls, views, last, world } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  const before = views.length;
  calls.length = 0;
  world.overviews.push(ready("acme", "Widgets", { checkedAt: 9, issues: [] }));
  await model.poll();
  expect(calls).toEqual(["repositories", { overview: WIDGETS, epoch: 3 }]);
  expect(last()).toMatchObject({ selected: "acme/widgets", overview: { checkedAt: 9 } });
  // Never flagged as reading, so the page does not flicker on each tick.
  expect(views.slice(before).every((view) => !view.refreshing)).toBe(true);
});

it("polls through the sidebar project when the backend cannot list", async () => {
  const { model, calls, last, world } = backend({ listing: false });
  await model.load({ selectedProjectId: WIDGETS });
  calls.length = 0;
  world.overviews.push(ready("acme", "selected", { checkedAt: 7 }));
  await model.poll();
  expect(calls).toEqual(["overview"]);
  expect(last().overview).toMatchObject({ checkedAt: 7 });
});

it("does not poll before a load, while busy, without a readable connection, or when hidden", async () => {
  const idle = backend();
  await idle.model.poll();
  expect(idle.calls).toEqual([]);

  const missing = backend({ status: "missing" });
  await missing.model.load({ selectedProjectId: WIDGETS });
  missing.calls.length = 0;
  await missing.model.poll();
  expect(missing.calls).toEqual([]);

  const busy = backend();
  const slow = gate(ready("acme", "Widgets"));
  busy.world.overviews.push(slow.reply);
  const loading = busy.model.load({ selectedProjectId: WIDGETS });
  await settle();
  busy.calls.length = 0;
  await busy.model.poll();
  expect(busy.calls).toEqual([]);
  slow.release();
  await loading;

  busy.model.dispose();
  busy.calls.length = 0;
  await busy.model.poll();
  expect(busy.calls).toEqual([]);
});

it("keeps what is on screen when a poll fails, and tries again on the next one", async () => {
  const { model, last, fail, world } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  fail.overview.push("GitHub is unreachable");
  await model.poll();
  expect(last()).toMatchObject({ error: "", overview: { state: "ready" } });
  fail.list = "no listing";
  await model.poll();
  expect(last()).toMatchObject({ error: "", listError: "", overview: { state: "ready" } });
  fail.list = "";
  world.overviews.push(ready("acme", "Widgets", { checkedAt: 11 }));
  await model.poll();
  expect(last().overview).toMatchObject({ checkedAt: 11 });
});

it("clears an earlier repository error once a poll reads successfully", async () => {
  const { model, last, fail } = backend();
  // The first failure triggers one fresh listing, which fails too.
  fail.overview.push("down.", "down.");
  await model.load({ selectedProjectId: WIDGETS });
  expect(last().error).toBe("down.");
  await model.poll();
  expect(last()).toMatchObject({ error: "", overview: { state: "ready" } });
});

it("reads the page from the top when a project opens, closes or changes its remote", async () => {
  const { model, views, last, world } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  // The database was replaced: the listing carries a new epoch.
  world.repositories = { ...twoRepositories(), databaseEpoch: 4 };
  const before = views.length;
  await model.poll();
  expect(views.slice(before).some((view) => view.refreshing)).toBe(true);
  expect(last()).toMatchObject({ refreshing: false, repositories: { databaseEpoch: 4 } });
  // The shown repository's last project closed.
  world.repositories = {
    ...world.repositories,
    repositories: world.repositories.repositories.filter(
      (entry) => entry.repository.name !== "Widgets",
    ),
  };
  await model.poll();
  expect(last().selected).toBe("acme/api");
});

it("drops a poll that a newer action has superseded", async () => {
  const { model, last, world } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  const slow = gate(ready("acme", "Widgets", { checkedAt: 1 }));
  world.overviews.push(slow.reply);
  const polling = model.poll();
  await settle();
  await model.select("acme/api");
  slow.release();
  await polling;
  expect(last()).toMatchObject({ selected: "acme/api", overview: { repository: { name: "api" } } });
});

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const merge: GithubWrite = { action: "merge", number: 42, method: "squash", head: HEAD };

it("says what each change did, might have done, or why GitHub refused it", () => {
  const done = { done: true, problem: null, uncertain: false };
  expect(
    githubWriteNotice({ action: "comment", target: "issue", number: 3, body: "hi" }, done),
  ).toEqual({ kind: "success", text: "Commented on issue #3" });
  expect(githubWriteNotice(merge, done).text).toBe("Merged pull request #42");
  expect(
    githubWriteNotice({ action: "set-state", target: "pull", number: 5, state: "closed" }, done)
      .text,
  ).toBe("Closed pull request #5");
  expect(
    githubWriteNotice({ action: "set-state", target: "issue", number: 5, state: "open" }, done)
      .text,
  ).toBe("Reopened issue #5");
  const rerun: GithubWrite = { action: "rerun-failed", number: 42, head: HEAD };
  expect(githubWriteNotice(rerun, { ...done, rerun: 1 }).text).toBe(
    "Started 1 failed workflow run of pull request #42 again",
  );
  expect(githubWriteNotice(rerun, { ...done, rerun: 3 }).text).toContain("3 failed workflow runs");
  expect(githubWriteNotice(rerun, { ...done, rerun: 0 }).text).toBe(
    "No failed GitHub Actions runs to start again for pull request #42",
  );
  const unknown = githubWriteNotice(merge, { done: false, problem: "network", uncertain: true });
  expect(unknown.kind).toBe("warning");
  expect(unknown.text).toContain("may or may not have happened");
  expect(githubWriteNotice(merge, { done: false, problem: "conflict", uncertain: false })).toEqual({
    kind: "error",
    text: "Could not merge pull request #42: GitHub refused this change in the item's current state",
  });
});

it("writes through the shown repository's project, then reads the list again", async () => {
  const { model, calls, last } = backend();
  await model.load({ selectedProjectId: HOTFIX });
  calls.length = 0;
  const notice = await model.write(merge);
  expect(notice).toEqual({ kind: "success", text: "Merged pull request #42" });
  // The sidebar's project names the repository; the list and the repository are read again.
  expect(calls).toEqual([
    { write: merge, project: HOTFIX, epoch: 3 },
    "repositories",
    { overview: HOTFIX, epoch: 3 },
  ]);
  expect(last()).toMatchObject({ writing: false, writeNotice: notice, selected: "acme/api" });
  model.dismissNotice();
  expect(last().writeNotice).toBeNull();
});

it("reads again after an unknown outcome, but not after a refusal or a failed request", async () => {
  const { model, calls, world, last } = backend();
  await model.load({ selectedProjectId: WIDGETS });
  calls.length = 0;
  world.writes.push({ done: false, problem: "network", uncertain: true });
  expect((await model.write(merge))?.kind).toBe("warning");
  expect(calls).toHaveLength(3);
  calls.length = 0;
  world.writes.push({ done: false, problem: "conflict", uncertain: false });
  expect((await model.write(merge))?.kind).toBe("error");
  world.writes.push(new Error("The backend stopped"));
  expect(await model.write(merge)).toEqual({ kind: "error", text: "The backend stopped." });
  // Each was sent once; nothing was read again or retried.
  expect(calls).toEqual([
    { write: merge, project: WIDGETS, epoch: 3 },
    { write: merge, project: WIDGETS, epoch: 3 },
  ]);
  expect(last().writing).toBe(false);
});

it("sends one change at a time, and none without a readable connection or an open project", async () => {
  const { model, calls, world, last } = backend();
  expect(await model.write(merge)).toBeNull();
  await model.load({ selectedProjectId: WIDGETS });
  calls.length = 0;
  const held = gate<GithubWriteResult>({ done: true, problem: null, uncertain: false });
  world.writes.push(held.reply);
  const first = model.write(merge);
  await settle();
  expect(last().writing).toBe(true);
  expect(await model.write(merge)).toBeNull();
  held.release();
  await first;
  expect(
    calls.filter((call) => typeof call === "object" && call !== null && "write" in call),
  ).toHaveLength(1);

  // The shown repository's projects all closed: nothing is sent, and the page says why.
  world.repositories = { databaseEpoch: 3, repositories: [], otherProjects: 0 };
  await model.refresh();
  calls.length = 0;
  expect((await model.write(merge))?.text).toBe(
    "Open this repository's project in Code60 before changing it on GitHub",
  );
  expect(calls).toEqual([]);
});

it("warns about a token that expires within a week, and never about one without an expiry", () => {
  const now = Date.parse("2026-12-05T00:00:00Z");
  const token = (expiresAt: string | null) => ({
    ...state("connected", { login: "octo", name: null }),
    token: { kind: "fine-grained" as const, expiresAt },
  });
  expect(githubTokenExpiring(token("2026-12-12T00:00:00Z"), now)).toBe(true);
  expect(githubTokenExpiring(token("2026-12-12T00:00:01Z"), now)).toBe(false);
  expect(githubTokenExpiring(token(null), now)).toBe(false);
  expect(githubTokenExpiring(token("not a time"), now)).toBe(false);
  expect(githubTokenExpiring(state("connected"), now)).toBe(false);
  expect(githubTokenExpiring("loading", now)).toBe(false);
});

it("starts a sign-in, watches it only while it waits, then reads the repository once connected", async () => {
  const { model, calls, world, last } = backend({ status: "missing" });
  // Nothing to watch before a load or while no sign-in waits.
  await model.watchSignIn();
  expect(calls).toEqual([]);
  await model.load({ selectedProjectId: WIDGETS });
  await model.watchSignIn();
  expect(calls).toEqual([{ action: "status" }]);

  expect(await model.signIn()).toBe(true);
  expect(calls.at(-1)).toEqual({ action: "sign-in" });
  expect(last().connection).toMatchObject({ signIn: { state: "waiting", userCode: "WDJB-MJHT" } });

  await model.watchSignIn();
  expect(calls.at(-1)).toEqual({ action: "status" });
  expect(last().overview).toBeNull();

  // The user approved on GitHub: the backend now holds a token.
  world.status = "connected";
  world.signIn = undefined;
  await model.watchSignIn();
  expect(calls.slice(-3)).toEqual([
    { action: "status" },
    "repositories",
    { overview: WIDGETS, epoch: 3 },
  ]);
  expect(last()).toMatchObject({
    connection: { status: "connected" },
    overview: { state: "ready" },
  });
  const asked = calls.length;
  await model.watchSignIn();
  expect(calls).toHaveLength(asked);
});

it("cancels a waiting sign-in, and asks for memory consent as a token does", async () => {
  const { model, calls, last } = backend({ status: "unavailable" });
  await model.load();
  await model.signIn();
  expect(calls.at(-1)).toEqual({ action: "sign-in", temporary: true });
  expect(await model.cancelSignIn()).toBe(true);
  expect(calls.at(-1)).toEqual({ action: "cancel-sign-in" });
  expect(last().connection).not.toHaveProperty("signIn");
});
