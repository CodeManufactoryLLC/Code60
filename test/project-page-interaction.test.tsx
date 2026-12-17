import { afterEach, describe, expect, it, vi } from "vitest";
import type { GithubProjects } from "../src/bridge/index.js";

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

import { ErrorNotice } from "../src/renderer/error-notice.js";
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import {
  ProjectFactory,
  ProjectFactoryWizard,
} from "../src/renderer/plugins/factory/project-factory.js";
import {
  type ProjectGithubApi,
  useProjectGithub,
} from "../src/renderer/plugins/tasks/project-github.js";
import { ProjectSettings } from "../src/renderer/plugins/tasks/project-settings.js";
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
const project = { id: app, path: "/code/app", active: true, loaded: true };

describe("a project's Settings tab", () => {
  function setup(listAll: FactoryApi["listAll"]) {
    const api = { listAll: vi.fn(listAll) } as unknown as FactoryApi & {
      listAll: ReturnType<typeof vi.fn>;
    };
    const onOpenWorkflow = vi.fn();
    const onOpenSpec = vi.fn();
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectSettings({
            factory: { api, onOpenWorkflow },
            identity,
            project,
            open: true,
            revision: "2:0",
            onOpenSpec,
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
    const button = (label: string) =>
      tree.find((node) => text(node) === label && "onClick" in node.props)?.props;
    return { api, onOpenWorkflow, onOpenSpec, render, load, find, button, tree: () => tree };
  }

  it("reads the Factory, then shows it under its heading", async () => {
    const page = setup(async () => ({ factories: [{ projectId: app, enabled: true }] }) as never);
    page.render();
    expect(page.tree().find((node) => node.type === "h2")?.props.children).toBe("Factory");
    expect(page.tree().some((node) => node.props.description === "Reading the Factory…")).toBe(
      true,
    );
    await page.load();
    expect(page.api.listAll).toHaveBeenCalledExactlyOnceWith({ databaseEpoch: 1 });
    expect(page.find(ProjectFactory)).toMatchObject({
      api: page.api,
      identity,
      open: true,
      revision: "2:0",
      onOpenSpec: page.onOpenSpec,
      onOpenWorkflow: page.onOpenWorkflow,
    });
    expect(page.button("New Factory")).toBeUndefined();
  });

  it("offers New Factory for a project without one, and shows the Factory once created", async () => {
    const page = setup(async () => ({ factories: [] }) as never);
    await page.load();
    expect(page.find(ProjectFactory)).toBeUndefined();
    expect(page.find(ProjectFactoryWizard)).toBeUndefined();
    call(page.button("New Factory"), "onClick");
    page.render();
    expect(page.find(ProjectFactoryWizard)).toMatchObject({ identity, project });
    call(page.find(ProjectFactoryWizard), "onClose");
    page.render();
    expect(page.find(ProjectFactoryWizard)).toBeUndefined();

    call(page.button("New Factory"), "onClick");
    page.render();
    call(page.find(ProjectFactoryWizard), "onCreated");
    page.render();
    expect(page.find(ProjectFactoryWizard)).toBeUndefined();
    expect(page.find(ProjectFactory)).toBeDefined();
  });

  it("says why the Factory could not be read, and reads again on Retry", async () => {
    const page = setup(async () => Promise.reject(new Error("No database.")));
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not read the Factory. No database.",
    });
    page.api.listAll.mockResolvedValueOnce({ factories: [] });
    call((page.find(ErrorNotice) as { action: Props }).action, "onClick");
    page.render();
    expect(page.find(ErrorNotice)).toBeUndefined();
    await page.load();
    expect(page.api.listAll).toHaveBeenCalledTimes(2);
    expect(page.button("New Factory")).toBeDefined();
  });

  it("ignores a check that ends after the tab closed", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const page = setup(() => new Promise((resolve) => (answer = resolve as never)));
    page.render();
    harness().unmount();
    answer({ factories: [] });
    await settle();
    // Shown again, it checks afresh and shows nothing it did not read itself.
    page.render();
    expect(page.button("New Factory")).toBeUndefined();
    expect(page.api.listAll).toHaveBeenCalledTimes(2);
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
