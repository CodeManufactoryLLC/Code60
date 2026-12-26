import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { GithubProjects, Snapshot } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import { AskStore, AskStoreContext } from "../src/renderer/ask-store.js";
import { PageTitle } from "../src/renderer/page-title.js";
import { ProjectChats } from "../src/renderer/plugins/projects-page/project-chats.js";
import {
  type ProjectGithubApi,
  ProjectIssues,
  ProjectPullRequests,
  useProjectGithub,
} from "../src/renderer/plugins/projects-page/project-github.js";
import { ProjectsPage } from "../src/renderer/plugins/projects-page/projects-page.js";
import { SelectProjectButton } from "../src/renderer/select-project-button.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Props = Record<string, unknown>;
type Node = ReturnType<typeof elements>[number];
const call = (props: Props | undefined, name: string, ...args: unknown[]) =>
  (props?.[name] as ((...args: unknown[]) => unknown) | undefined)?.(...args);
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";
/** Lets fake API replies and their follow-up updates land. */
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};
afterEach(() => harness().unmount());

const app = "01900000-0000-4000-8000-000000000010";
const identity = { projectId: app, databaseEpoch: 1 };

describe("the Projects page", () => {
  const api = "01900000-0000-4000-8000-000000000011";
  /** A known project; loaded ones run under an ID equal to their stored one. */
  const known = (id: string, path: string, loaded?: { active: boolean }) => ({
    id,
    path,
    openedAt: "2026-12-01T00:00:00.000Z",
    ...(loaded ? { instanceId: id, loaded: { ...loaded, chatIds: [], workerIds: [] } } : {}),
  });
  function setup({
    github: withGithub = true,
    // In path order, as the backend lists them; the second has work running.
    projects = [
      known(api, "/code/api", { active: false }),
      known(app, "/code/app", { active: true }),
      known("01900000-0000-4000-8000-000000000012", "/code/old"),
    ],
  } = {}) {
    const github = {
      read: vi.fn(async ({ projectIds }: { projectIds: string[] }) => ({
        databaseEpoch: 1,
        projects: projectIds.map((projectId) => ({ projectId, state: "not-connected" })),
      })),
    };
    const list = vi.fn((projectId: string) =>
      projectId === app ? [{ id: "chat-1", title: "Chat 1" }] : undefined,
    );
    const open = vi.fn();
    const openProject = vi.fn();
    const loadProject = vi.fn();
    const snapshot = { databaseEpoch: 1, knownProjects: projects } as unknown as Snapshot;
    let active = true;
    // The project its tab shows, chosen in the Primary Sidebar's Projects view.
    let project: string | undefined;
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectsPage({
            snapshot,
            project,
            active,
            github: withGithub ? (github as unknown as ProjectGithubApi) : undefined,
            chats: { list, open },
            onOpenProject: openProject,
            onLoadProject: loadProject,
          }),
        ),
      );
      return tree;
    };
    const load = async () => {
      render();
      await settle();
      return render();
    };
    const find = (type: unknown) => tree.find((node) => node.type === type)?.props;
    const tabs = () => tree.find((node) => typeof node.props.selectedIndex === "number")?.props;
    const tabNames = () =>
      tree
        .filter((node) => (node.type as { displayName?: string }).displayName === "Tab")
        .map(text);
    return {
      github,
      list,
      open,
      openProject,
      loadProject,
      load,
      find,
      tabNames,
      tree: () => tree,
      /** The page's title, and the path its tooltip gives. */
      title: () => {
        const name = elements(find(PageTitle)?.children)[0]?.props;
        return { name: text(name?.children), path: name?.["data-tooltip"] };
      },
      /** Shows another project's page, as its tab does. */
      pick: async (id: string) => {
        project = id;
        return load();
      },
      selected: () => tabNames()[tabs()?.selectedIndex as number],
      /** Chooses a tab by its name, as a click on it does. */
      choose: async (name: string) => {
        call(tabs(), "onChange", { selectedIndex: tabNames().indexOf(name) });
        return load();
      },
      /** Puts another page in front, or the Projects page back in front. */
      show: async (front: boolean) => {
        active = front;
        return load();
      },
    };
  }

  it("opens on Chats of the first known project, and shows the project its tab names", async () => {
    const page = setup();
    await page.load();
    expect(page.find(PageTitle)?.page).toBe("projects");
    expect(page.tabNames()).toEqual(["Pull requests", "Issues", "Chats"]);
    expect(page.selected()).toBe("Chats");
    expect(page.title()).toEqual({ name: "api", path: "/code/api" });
    // The list of projects lives in the sidebar, so the page offers no picker.
    expect(page.find(SelectProjectButton)).toBeUndefined();
    // The first project is not open, so it has no chats to list, and can be opened there.
    expect(page.find(ProjectChats)?.chats).toBeUndefined();
    call(page.find(ProjectChats), "onLoad");
    expect(page.loadProject).toHaveBeenCalledExactlyOnceWith("/code/api");

    await page.pick(app);
    expect(page.title().name).toBe("app");
    expect(page.selected()).toBe("Chats");
    expect(page.list).toHaveBeenLastCalledWith(app);
    expect(page.find(ProjectChats)?.chats).toEqual([{ id: "chat-1", title: "Chat 1" }]);
    call(page.find(ProjectChats), "onOpen", "chat-1");
    expect(page.open).toHaveBeenCalledWith("chat-1");
  });

  it("reads GitHub only while Pull requests or Issues is shown, once for both, per project", async () => {
    const page = setup();
    await page.load();
    expect(page.github.read).not.toHaveBeenCalled();
    await page.choose("Pull requests");
    expect(page.github.read).toHaveBeenCalledExactlyOnceWith({
      projectIds: [api],
      databaseEpoch: 1,
    });
    expect(page.find(ProjectPullRequests)).toMatchObject({
      name: "api",
      read: { state: "ready", overview: { projectId: api, state: "not-connected" } },
    });
    // Only the shown tab renders, and Issues shows the same read.
    expect(page.find(ProjectChats)).toBeUndefined();
    await page.choose("Issues");
    expect(page.github.read).toHaveBeenCalledTimes(1);
    expect(page.find(ProjectIssues)).toMatchObject({ name: "api", read: { state: "ready" } });
    // Another project's page keeps a tab of its own, and is read for itself.
    await page.pick(app);
    expect(page.selected()).toBe("Chats");
    expect(page.github.read).toHaveBeenCalledTimes(1);
    await page.choose("Issues");
    expect(page.github.read).toHaveBeenLastCalledWith({ projectIds: [app], databaseEpoch: 1 });
    call(page.find(ProjectIssues), "onRetry");
    await page.load();
    expect(page.github.read).toHaveBeenCalledTimes(3);
    // Leaving the page or the tab reads nothing more; coming back reads again.
    await page.show(false);
    await page.choose("Chats");
    await page.show(true);
    expect(page.github.read).toHaveBeenCalledTimes(3);
    await page.choose("Pull requests");
    expect(page.github.read).toHaveBeenCalledTimes(4);
  });

  it("has only Chats without GitHub, and names a lone project", async () => {
    const page = setup({
      github: false,
      projects: [known(app, "/code/app", { active: true })],
    });
    await page.load();
    expect(page.tabNames()).toEqual(["Chats"]);
    expect(page.selected()).toBe("Chats");
    expect(page.title()).toEqual({ name: "app", path: "/code/app" });
  });

  it("offers Ask its project while shown, and nothing after leaving", async () => {
    // The hook harness reads a context's current value; no provider is mounted.
    const context = AskStoreContext as unknown as { _currentValue: AskStore | undefined };
    const store = new AskStore();
    context._currentValue = store;
    onTestFinished(() => {
      context._currentValue = undefined;
    });
    const page = setup();
    await page.load();
    expect(store.snapshot().page).toEqual({
      label: "Project: api",
      page: { kind: "project", project: "/code/api" },
    });
    await page.show(false);
    expect(store.snapshot().page).toBeUndefined();
  });

  it("offers to add a project when none is known", async () => {
    const page = setup({ projects: [] });
    await page.load();
    expect(page.tabNames()).toEqual([]);
    call(page.find(SelectProjectButton), "onClick");
    expect(page.openProject).toHaveBeenCalledOnce();
    expect(page.github.read).not.toHaveBeenCalled();
  });
});

describe("reading a project's repository", () => {
  const ready = (projectId: string): GithubProjects => ({
    databaseEpoch: 1,
    projects: [
      {
        projectId,
        state: "ready",
        problem: null,
        repository: { owner: "acme", name: "app" },
        pullRequests: [],
        mergedPullRequests: [],
        issues: [],
        checkedAt: 1,
      },
    ],
  });
  function setup(read: ProjectGithubApi["read"]) {
    const api = { read: vi.fn(read) };
    let state = { identity: identity as typeof identity | undefined, shown: true };
    let result: ReturnType<typeof useProjectGithub> | undefined;
    const render = (next: Partial<typeof state> = {}) => {
      state = { ...state, ...next };
      result = harness().render(() => useProjectGithub(api, state.identity, state.shown));
      return result;
    };
    const load = async (next: Partial<typeof state> = {}) => {
      render(next);
      await settle();
      return render();
    };
    return { api, render, load, result: () => result };
  }

  it("reads the shown project once, and drops a read that ends after it changed", async () => {
    const page = setup(async ({ projectIds }) => ready(projectIds[0] ?? ""));
    expect(page.render().read).toEqual({ state: "loading" });
    const loaded = await page.load();
    expect(page.api.read).toHaveBeenCalledExactlyOnceWith({
      projectIds: [app],
      databaseEpoch: 1,
    });
    expect(loaded.read).toMatchObject({ state: "ready", overview: { projectId: app } });
    await page.load();
    expect(page.api.read).toHaveBeenCalledTimes(1);

    // Hidden, nothing is read; shown again, it reads again.
    expect((await page.load({ shown: false })).read).toEqual({ state: "loading" });
    expect(page.api.read).toHaveBeenCalledTimes(1);
    await page.load({ shown: true });
    expect(page.api.read).toHaveBeenCalledTimes(2);

    // A read for a project left behind shows nothing.
    let answer: (value: GithubProjects) => void = () => undefined;
    page.api.read.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    page.render().retry();
    page.render();
    const other = { projectId: "01900000-0000-4000-8000-000000000011", databaseEpoch: 1 };
    await page.load({ identity: other });
    answer(ready(app));
    await settle();
    expect(page.render().read).toMatchObject({
      state: "ready",
      overview: { projectId: other.projectId },
    });
  });

  it("says why a read failed, or that it named another project, and reads nothing without one", async () => {
    const page = setup(async () => Promise.reject(new Error("The backend stopped.")));
    expect((await page.load()).read).toEqual({ state: "failed", error: "The backend stopped." });
    page.api.read.mockResolvedValueOnce(ready("another"));
    page.render().retry();
    expect((await page.load()).read).toEqual({ state: "failed", error: "Try again." });
    await page.load({ identity: undefined });
    expect(page.api.read).toHaveBeenCalledTimes(2);
  });
});
