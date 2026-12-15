import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AllProjectTasks,
  type AllSpecs,
  FACTORY_DEFAULT_SETTINGS,
  renderSpecResync,
  renderSpecReviseStep,
  renderSpecWriteStep,
  type Spec,
  type SpecTask,
  type WorkflowRecord,
} from "../src/bridge/index.js";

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

import { Link, OverflowMenuItem, ProgressIndicator } from "@carbon/react";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { PageTitle } from "../src/renderer/page-title.js";
import {
  SpecBuild,
  SpecPullRequest,
  SpecTabs,
} from "../src/renderer/plugins/specs/spec-overview.js";
import { type SpecsApi, specsApi } from "../src/renderer/plugins/specs/specs-api.js";
import {
  type SpecChatStatus,
  SpecList,
  SpecsPage,
  SpecView,
  type SpecWork,
  type SpecWorkflows,
} from "../src/renderer/plugins/specs/specs-page.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
const invoke = (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== "function") throw new Error("No handler");
  return handler(...args);
};
/** A page's elements, with what the open spec's tabs hold, which sits in a prop. */
const withPanels = (node: unknown): Node[] =>
  elements(node).flatMap((each) =>
    each.type === SpecTabs
      ? [each, ...Object.values(each.props.panels as object).flatMap(withPanels)]
      : [each],
  );
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

const projectId = "01900000-0000-4000-8000-000000000020";
const identity = { projectId, databaseEpoch: 3 };
const at = "2026-12-06T12:00:00.000Z";
const spec = (id: string, title: string): Spec => ({
  id,
  title,
  intent: "Show every run that needs me in one inbox.",
  requirements: [
    {
      id: "REQ-1.1",
      title: "List waiting runs",
      section: "Inbox",
      text: "When a run waits, the app shall list it.",
    },
  ],
  design: null,
  plan: null,
  steps: {
    intent: { status: "approved", approvedAt: "2026-12-06T10:00:00.000Z" },
    requirements: { status: "draft" },
    design: { status: "empty" },
    plan: { status: "empty" },
  },
  revision: 4,
  createdAt: "2026-12-06T09:00:00.000Z",
  updatedAt: "2026-12-06T11:00:00.000Z",
});
const first = spec("8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10", "Inbox alerts");
const second = {
  ...spec("8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a11", "Desktop alerts"),
  updatedAt: "2026-12-07T11:00:00.000Z",
};
/** All four steps approved, with a plan that can run. */
const runnable: Spec = {
  ...first,
  plan: {
    stages: [
      {
        name: "Build",
        tasks: [
          {
            id: "T1",
            title: "List waiting runs",
            lane: "Lane A",
            requirementIds: ["REQ-1.1"],
            needs: [],
            details: "",
          },
        ],
      },
    ],
  },
  steps: {
    intent: { status: "approved", approvedAt: at },
    requirements: { status: "approved", approvedAt: at },
    design: { status: "approved", approvedAt: at },
    plan: { status: "approved", approvedAt: at },
  },
};
/** The intent is approved and the requirements are not written yet. */
const approvedIntent: Spec = {
  ...first,
  requirements: [],
  steps: { ...first.steps, requirements: { status: "empty" } },
};
const other = "01900000-0000-4000-8000-000000000021";
/** A spec as the list of every project's specs names it: in `project`, by default the app. */
const summary = ({ id, title, steps, revision, updatedAt }: Spec, project = projectId) => ({
  id,
  title,
  steps,
  revision,
  updatedAt,
  projectId: project,
});
/** A loaded test project. It runs under a runtime ID equal to its stored one, for short fixtures. */
const loadedProject = (id: string, path: string, active = false) => ({
  id,
  instanceId: id,
  path,
  openedAt: "2026-12-01T00:00:00.000Z",
  loaded: { active, chatIds: [], workerIds: [] },
});
/** Two loaded projects: app (active) and other. */
const twoProjects = {
  knownProjects: [loadedProject(projectId, "/code/app", true), loadedProject(other, "/code/other")],
};
const taskId = "00000000-0000-4000-8000-0000000000aa";
/** The spec's task in `status`. */
const taskIn =
  (status: SpecTask["status"], factoryOn = false) =>
  async (request: { id: string }): Promise<SpecTask> => ({
    id: taskId,
    specId: request.id,
    status,
    revision: 1,
    factoryOn,
  });

afterEach(() => {
  harness().unmount();
});

/** A fake of the application's spec chats; `state` changes what the next render sees. */
/** The folder the one assistant names the app project by. */
const APP = "/code/app";

function chatPort(status: SpecChatStatus = "ready") {
  const state = { status };
  return {
    state,
    bar: vi.fn(() => "chat bar"),
    status: vi.fn(() => state.status),
    start: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
  };
}

interface Setup {
  api?: Partial<SpecsApi>;
  open?: boolean;
  snapshot?: Partial<ShownSnapshot>;
  chat?: ReturnType<typeof chatPort>;
  focus?: { project: string; specId: string };
  workflows?: SpecWorkflows;
  work?: SpecWork;
}

function setup({ api: result = {}, open = true, snapshot: fields = {}, ...props }: Setup = {}) {
  const api = {
    listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(first), summary(second)] })),
    get: vi.fn(async (request: { id: string }) => (request.id === second.id ? second : first)),
    approve: vi.fn(async () => first),
    delete: vi.fn(async (): Promise<{ deleted: true } | null> => ({ deleted: true })),
    openWebLink: vi.fn(async () => true),
    linkRun: vi.fn(async () => first),
    task: vi.fn(taskIn("spec")),
    ...result,
  };
  const snapshot = {
    databaseEpoch: 3,
    knownProjects: open ? [loadedProject(projectId, "/code/app", true)] : [],
    pluginRevisions: { specs: 2 },
    ...fields,
  } as unknown as ShownSnapshot;
  const onOpenProject = vi.fn();
  const onOpenProjectsPage = vi.fn();
  const view = { active: true, focus: props.focus };
  let tree: Node[] = [];
  const render = () => {
    tree = withPanels(
      harness().render(() =>
        SpecsPage({
          api: api as SpecsApi,
          snapshot,
          active: view.active,
          focus: view.focus,
          onOpenProject,
          onOpenProjectsPage,
          chat: props.chat,
          workflows: props.workflows,
          work: props.work,
        }),
      ),
    );
    return tree;
  };
  /** Renders until the list and the opened spec have both arrived. */
  const load = async () => {
    for (let pass = 0; pass < 4; pass++) {
      render();
      await settle();
    }
    return render();
  };
  const find = (type: unknown) => tree.find((node) => node.type === type)?.props;
  /** The page header: its title, breadcrumb, state and actions. */
  const title = () => find(PageTitle);
  const primary = () =>
    title()?.primaryAction as
      | { label: string; disabled?: boolean; reason?: string; run(): void }
      | undefined;
  /** The overflow menu's items by their text. */
  const menu = () =>
    elements(title()?.actionBarItems)
      .filter((node) => node.type === OverflowMenuItem)
      .map((node) => node.props);
  const item = (label: string) => menu().find((props) => props.itemText === label);
  const crumbs = () =>
    elements(title()?.breadcrumb)
      .filter((node) => node.type === Link)
      .map((node) => node.props);
  /** The list shown when no spec is chosen. */
  const list = () => find(SpecList) as { rows: { title: string }[]; onOpen(id: string): void };
  return {
    api,
    view,
    onOpenProject,
    onOpenProjectsPage,
    render,
    load,
    find,
    title,
    primary,
    menu,
    item,
    crumbs,
    list,
  };
}

/** Opens `specId` from the list, as a person does. */
async function openFromList(page: ReturnType<typeof setup>, specId = first.id) {
  await page.load();
  invoke(page.list()?.onOpen, specId);
  return page.load();
}

describe("Specs page", () => {
  it("asks for a project when none is open", () => {
    const page = setup({ open: false });
    const tree = page.render();
    expect(text(tree.find((node) => node.type === "p"))).toBe("Open a project to see its specs.");
    const open = tree.find((node) => text(node) === "Open Project");
    invoke(open?.props.onClick);
    expect(page.onOpenProject).toHaveBeenCalled();
  });

  it("lists every project's specs, newest first, when no spec is chosen", async () => {
    const statuses = vi.fn(
      async (): Promise<AllProjectTasks> => ({
        boards: [
          {
            projectId: other,
            tasks: [
              {
                id: taskId,
                specId: second.id,
                name: second.title,
                tags: [],
                status: "factory-building",
                position: 0,
                revision: 1,
                createdAt: at,
                updatedAt: at,
              },
            ],
          },
        ],
        omitted: 0,
      }),
    );
    const page = setup({
      api: {
        listAll: vi.fn(async () => ({ specs: [summary(first), summary(second, other)] })),
      },
      snapshot: twoProjects,
      work: { statuses },
    });
    await page.load();
    expect(page.api.listAll).toHaveBeenCalledWith({ databaseEpoch: 3 });
    expect(statuses).toHaveBeenCalledWith({ databaseEpoch: 3 });
    expect(page.api.get).not.toHaveBeenCalled();
    expect(page.list().rows).toEqual([
      {
        id: second.id,
        title: "Desktop alerts",
        project: "other",
        state: "Building",
        updatedAt: second.updatedAt,
      },
      {
        id: first.id,
        title: "Inbox alerts",
        project: "app",
        state: "Requirements needs approval",
        updatedAt: first.updatedAt,
      },
    ]);
    // The list's page is titled Specs, with no actions of its own.
    expect(page.title()?.children).toBeUndefined();
    expect(page.title()?.primaryAction).toBeUndefined();
  });

  it("opens the spec the person chooses from the list", async () => {
    const page = setup();
    await openFromList(page, second.id);
    expect(page.api.get).toHaveBeenLastCalledWith({ ...identity, id: second.id });
    expect(page.find(SpecView)).toMatchObject({ spec: second, busy: false });
    expect(page.title()?.children).toBe("Desktop alerts");
    expect(page.find("section")?.["aria-label"]).toBe("Desktop alerts");
    expect(page.list()).toBeUndefined();
  });

  it("opens the spec another page asks for, in its own project", async () => {
    const page = setup({
      api: { listAll: vi.fn(async () => ({ specs: [summary(first), summary(second, other)] })) },
      snapshot: twoProjects,
      focus: { project: other, specId: second.id },
    });
    await page.load();
    expect(page.api.get).toHaveBeenLastCalledWith({
      projectId: other,
      databaseEpoch: 3,
      id: second.id,
    });
    expect(page.find(SpecView)).toMatchObject({ spec: second });
  });

  it("shows the list when the spec asked for does not exist", async () => {
    const page = setup({ focus: { project: projectId, specId: "missing" } });
    await page.load();
    expect(page.list().rows).toHaveLength(2);
    expect(page.api.get).not.toHaveBeenCalled();
  });

  it("forgets the open spec once the page is left", async () => {
    const page = setup();
    await openFromList(page);
    expect(page.find(SpecView)).toBeDefined();
    page.view.active = false;
    await page.load();
    page.view.active = true;
    await page.load();
    expect(page.find(SpecView)).toBeUndefined();
    expect(page.list().rows).toHaveLength(2);
  });

  it("names the spec's project in a breadcrumb that opens the Projects page", async () => {
    const page = setup();
    await openFromList(page);
    const [projects, project] = page.crumbs();
    expect(text(projects?.children)).toBe("Projects");
    expect(text(project?.children)).toBe("app");
    const preventDefault = vi.fn();
    invoke(projects?.onClick, { preventDefault });
    expect(page.onOpenProjectsPage).toHaveBeenLastCalledWith(undefined);
    invoke(project?.onClick, { preventDefault });
    expect(page.onOpenProjectsPage).toHaveBeenLastCalledWith(projectId);
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });

  it("shows the spec's one state beside its title", async () => {
    const page = setup();
    await openFromList(page);
    expect(page.title()?.state).toBe("Requirements needs approval");
  });

  it("approves the next step at the revision the person saw", async () => {
    const page = setup();
    await openFromList(page);
    expect(page.primary()?.label).toBe("Approve Requirements");
    page.primary()?.run();
    await settle();
    expect(page.api.approve).toHaveBeenCalledWith({
      ...identity,
      id: first.id,
      revision: 4,
      step: "requirements",
    });
    // Approve on the section does the same.
    invoke(page.find(SpecView)?.onApprove, "requirements");
    await settle();
    expect(page.api.approve).toHaveBeenCalledTimes(2);
  });

  it("names the step when approval fails", async () => {
    const page = setup({
      api: {
        approve: vi.fn(async () => {
          throw new Error("The chat changed this spec.");
        }),
      },
    });
    await openFromList(page);
    page.primary()?.run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not approve requirements. The chat changed this spec.",
    });
  });

  it("deletes the open spec from the end of the menu, then shows the list", async () => {
    const page = setup();
    await openFromList(page);
    expect(page.menu().map((props) => props.itemText)).toEqual(["Delete"]);
    const remove = page.item("Delete");
    expect(remove?.isDelete).toBe(true);
    expect(remove?.hasDivider).toBe(false);
    invoke(remove?.onClick);
    await settle();
    expect(page.api.delete).toHaveBeenCalledWith({ ...identity, id: first.id });
    await page.load();
    expect(page.find(SpecView)).toBeUndefined();
    expect(page.list()).toBeDefined();
  });

  it("keeps the spec open when the person declines to delete it", async () => {
    const page = setup({ api: { delete: vi.fn(async () => null) } });
    await openFromList(page);
    invoke(page.item("Delete")?.onClick);
    await settle();
    await page.load();
    expect(page.find(SpecView)).toBeDefined();
  });

  it("runs a Ready spec by hand in its own project while the Factory is off (#613)", async () => {
    const workflows = { open: vi.fn(), start: vi.fn<SpecWorkflows["start"]>() };
    const queue = vi.fn(async () => ({}));
    const page = setup({
      api: {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(runnable)] })),
        get: vi.fn(async () => runnable),
        linkRun: vi.fn(async () => runnable),
        task: vi.fn(taskIn("ready")),
      },
      snapshot: twoProjects,
      focus: { project: projectId, specId: runnable.id },
      workflows,
      work: { queue },
    });
    await page.load();
    expect(page.title()?.state).toBe("Ready");
    expect(page.primary()?.label).toBe("Run manually");
    expect(page.menu().map((props) => props.itemText)).toEqual(["Add to Factory queue", "Delete"]);
    expect(page.item("Delete")?.hasDivider).toBe(true);
    page.primary()?.run();
    expect(workflows.start).toHaveBeenCalledWith(
      expect.objectContaining({ name: runnable.title }),
      expect.any(Function),
      identity,
    );
    // The spec records the workflow that started, in its own project.
    const workflowId = "33333333-3333-4333-8333-333333333333";
    await workflows.start.mock.calls[0]?.[1]({ id: workflowId } as WorkflowRecord);
    expect(page.api.linkRun).toHaveBeenCalledWith({
      ...identity,
      id: runnable.id,
      revision: runnable.revision,
      workflowId,
    });
    // Add to Factory queue stays in the menu.
    invoke(page.item("Add to Factory queue")?.onClick);
    await settle();
    expect(queue).toHaveBeenCalledWith({ ...identity, taskId, revision: 1 });
  });

  it("adds a Ready spec to the Factory queue while the Factory is on", async () => {
    const queue = vi.fn(async () => {
      throw new Error("The queue is full.");
    });
    const page = setup({
      api: {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(runnable)] })),
        get: vi.fn(async () => runnable),
        task: vi.fn(taskIn("ready", true)),
      },
      focus: { project: projectId, specId: runnable.id },
      workflows: { open: vi.fn(), start: vi.fn() },
      work: { queue },
    });
    await page.load();
    expect(page.primary()?.label).toBe("Add to Factory queue");
    expect(page.item("Run manually")).toBeDefined();
    page.primary()?.run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not add the spec to the Factory queue. The queue is full.",
    });
  });

  it("takes a queued spec back to Ready from the menu", async () => {
    const move = vi.fn(async () => ({}));
    const page = setup({
      api: {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(runnable)] })),
        get: vi.fn(async () => runnable),
        task: vi.fn(taskIn("factory-queued", true)),
      },
      focus: { project: projectId, specId: runnable.id },
      work: { move },
    });
    await page.load();
    expect(page.title()?.state).toBe("Queued");
    expect(page.primary()).toBeUndefined();
    invoke(page.item("Back to Ready")?.onClick);
    await settle();
    expect(move).toHaveBeenCalledWith({ ...identity, id: taskId, revision: 1, to: "ready" });
  });

  it("shows why the list could not be read", async () => {
    const page = setup({
      api: {
        listAll: vi.fn(async () => {
          throw new Error("The database is closed.");
        }),
      },
    });
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not read specs. The database is closed.",
    });
  });

  it("says only that there are no specs", async () => {
    const page = setup({ api: { listAll: vi.fn(async () => ({ specs: [] })) } });
    await page.load();
    expect(page.list().rows).toEqual([]);
  });
});

describe("Spec page tabs", () => {
  const workflowId = "01900000-0000-4000-8000-000000000077";
  const record = {
    id: workflowId,
    definition: { tasks: [] },
    snapshot: { status: "running", tasks: [], accepted: [] },
  } as unknown as WorkflowRecord;
  const withFactory = (status: SpecTask["status"], pull?: number) => {
    const factory = vi.fn(async () => ({
      enabled: true,
      revision: 1,
      settings: { ...FACTORY_DEFAULT_SETTINGS, maxAttempts: 3 },
      items: [
        {
          taskId,
          specId: runnable.id,
          workflowId,
          attempts: 1,
          ...(pull ? { pull, repository: "acme/app", stage: "review" as const } : {}),
        },
      ],
    }));
    const workflows = { open: vi.fn(), start: vi.fn() };
    const page = setup({
      api: {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(runnable)] })),
        get: vi.fn(async () => runnable),
        task: vi.fn(taskIn(status, true)),
        readWorkflow: vi.fn(async () => ({ record })),
      },
      focus: { project: projectId, specId: runnable.id },
      workflows,
      work: { factory, queue: vi.fn(async () => ({})) },
    });
    return { page, factory, workflows };
  };

  it("opens a spec in review on its pull request", async () => {
    const { page, factory } = withFactory("factory-review", 8);
    await page.load();
    expect(factory).toHaveBeenCalledWith(identity);
    expect(page.title()?.state).toBe("In review");
    expect(page.find(SpecTabs)).toMatchObject({
      tab: "pull-request",
      shown: ["spec", "build", "pull-request", "activity"],
    });
    expect(page.find(SpecPullRequest)).toMatchObject({ item: { pull: 8 } });
  });

  it("follows the build's workflow on the Build tab the person chooses", async () => {
    const { page } = withFactory("factory-review", 8);
    await page.load();
    expect(page.api.readWorkflow).not.toHaveBeenCalled();
    invoke(page.find(SpecTabs)?.onTab, "build");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("build");
    expect(page.api.readWorkflow).toHaveBeenCalledWith(workflowId);
    expect(page.find(SpecBuild)).toMatchObject({
      workflowId,
      view: { state: "ready", value: { status: "Running" } },
    });
  });

  it("opens the workflow while the spec builds", async () => {
    const { page, workflows } = withFactory("factory-building");
    await page.load();
    expect(page.title()?.state).toBe("Building");
    expect(page.find(SpecTabs)).toMatchObject({
      tab: "build",
      shown: ["spec", "build", "activity"],
    });
    expect(page.primary()?.label).toBe("Open workflow");
    page.primary()?.run();
    expect(workflows.open).toHaveBeenCalledWith(workflowId);
  });

  it("shows a draft's Spec and Activity only, keeping the tab the person chose", async () => {
    const page = setup({ work: { factory: vi.fn(async () => ({ items: [] }) as never) } });
    await openFromList(page);
    expect(page.find(SpecTabs)).toMatchObject({ tab: "spec", shown: ["spec", "activity"] });
    invoke(page.find(SpecTabs)?.onTab, "activity");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("activity");
    // A tab that is not shown falls back to Spec.
    invoke(page.find(SpecTabs)?.onTab, "build");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("spec");
  });
});

describe("Spec view", () => {
  it("approves a section's step from its heading row", () => {
    const onApprove = vi.fn();
    const tree = elements(
      harness().render(() =>
        SpecView({ spec: first, busy: false, openLink: async () => true, onApprove }),
      ),
    );
    const approve = tree.filter((node) => text(node) === "Approve" && "onClick" in node.props);
    expect(approve).toHaveLength(1);
    invoke(approve[0]?.props.onClick);
    expect(onApprove).toHaveBeenCalledWith("requirements");
  });

  it("collects a written step's changes and sends them", () => {
    const onAskForChanges = vi.fn();
    const open = vi.fn();
    let status: "none" | "ready" | "busy" = "ready";
    const view = () =>
      elements(
        harness().render(() =>
          SpecView({
            spec: first,
            busy: false,
            openLink: async () => true,
            onApprove: () => undefined,
            changes: { status, send: onAskForChanges, open, generate: () => {} },
          }),
        ),
      );
    // The step offers Edit beside Approve.
    expect(view().filter((node) => text(node) === "Approve")).toHaveLength(1);
    const asks = () => view().filter((node) => text(node) === "Edit" && "onClick" in node.props);
    expect(asks()).toHaveLength(1);
    // Back to the intent, which takes changes too.
    invoke(view().find((node) => text(node) === "Back" && "onClick" in node.props)?.props.onClick);
    invoke(asks()[0]?.props.onClick);
    const area = view().find((node) => node.props.labelText === "Changes to intent");
    expect(area).toBeDefined();
    const send = () => view().find((node) => text(node) === "Send to assistant");
    expect(send()?.props.disabled).toBe(true);
    invoke(area?.props.onChange, { target: { value: "Name the alerts." } });
    expect(send()?.props.disabled).toBe(false);
    invoke(send()?.props.onClick);
    expect(onAskForChanges).toHaveBeenCalledWith("intent", "Name the alerts.");
    expect(view().find((node) => node.props.labelText === "Changes to intent")).toBeUndefined();
    // Cancel closes the form without sending.
    invoke(view().find((node) => text(node) === "Edit")?.props.onClick);
    invoke(view().find((node) => text(node) === "Cancel")?.props.onClick);
    expect(view().find((node) => node.props.labelText === "Changes to intent")).toBeUndefined();
    expect(onAskForChanges).toHaveBeenCalledTimes(1);
    // A busy assistant cannot take changes yet.
    status = "busy";
    expect(view().find((node) => text(node) === "Edit")?.props.disabled).toBe(true);
    // With no assistant yet, Edit opens one rather than the form.
    status = "none";
    invoke(view().find((node) => text(node) === "Edit")?.props.onClick);
    expect(open).toHaveBeenCalledTimes(1);
    expect(view().find((node) => node.props.labelText === "Changes to intent")).toBeUndefined();
  });
});

describe("Spec form", () => {
  const form = (initial: Spec, props: Partial<Parameters<typeof SpecView>[0]> = {}) => {
    let value = initial;
    const onApprove = vi.fn();
    const view = () =>
      elements(
        harness().render(() =>
          SpecView({ spec: value, busy: false, openLink: async () => true, onApprove, ...props }),
        ),
      );
    const progress = () => view().find((node) => node.type === ProgressIndicator)?.props;
    const button = (label: string) =>
      view().find((node) => text(node) === label && "onClick" in node.props);
    const heading = () => text(view().find((node) => node.type === "h2"));
    const change = (next: Spec) => {
      value = next;
    };
    return { view, progress, button, heading, change, onApprove };
  };

  it("opens on the step to finish, goes back to any step and forward only to that step", () => {
    const shown = form(first);
    // Intent is approved, so the form opens on Requirements, written and waiting for approval.
    expect(shown.heading()).toBe("Requirements");
    expect(shown.progress()?.currentIndex).toBe(1);
    expect(shown.button("Approve")).toBeDefined();
    expect(shown.button("Next")).toBeUndefined();
    // Design and Plan wait for Requirements: the indicator ignores them.
    invoke(shown.progress()?.onChange, 3);
    expect(shown.heading()).toBe("Requirements");
    invoke(shown.button("Back")?.props.onClick);
    expect(shown.heading()).toBe("Intent");
    expect(shown.button("Back")?.props.disabled).toBe(true);
    // An approved step offers Next in place of Approve, and no state text.
    expect(shown.button("Approve")).toBeUndefined();
    expect(shown.view().some((node) => text(node) === "Approved")).toBe(false);
    invoke(shown.button("Next")?.props.onClick);
    expect(shown.heading()).toBe("Requirements");
    invoke(shown.progress()?.onChange, 0);
    expect(shown.heading()).toBe("Intent");
  });

  it("approves in place: Approve turns into Next, which moves on", () => {
    const shown = form(first);
    invoke(shown.button("Approve")?.props.onClick);
    expect(shown.onApprove).toHaveBeenCalledWith("requirements");
    shown.change({
      ...first,
      revision: first.revision + 1,
      steps: { ...first.steps, requirements: { status: "approved", approvedAt: at } },
    });
    // The form stays on Requirements until the person goes on.
    expect(shown.heading()).toBe("Requirements");
    expect(shown.button("Approve")).toBeUndefined();
    invoke(shown.button("Next")?.props.onClick);
    expect(shown.heading()).toBe("Design");
  });

  it("goes anywhere once every step is approved, with no Next on the plan", () => {
    const shown = form(runnable);
    expect(shown.heading()).toBe("Plan");
    expect(shown.button("Next")).toBeUndefined();
    invoke(shown.progress()?.onChange, 1);
    expect(shown.heading()).toBe("Requirements");
    invoke(shown.button("Next")?.props.onClick);
    expect(shown.heading()).toBe("Design");
  });

  it("offers Generate in place of an unwritten step, through the spec's assistant", () => {
    const written: Spec = {
      ...first,
      steps: { ...first.steps, requirements: { status: "approved", approvedAt: at } },
    };
    // With no assistant, Generate says why it is off.
    const alone = form(written);
    expect(alone.heading()).toBe("Design");
    expect(alone.view().some((node) => text(node) === "Not written yet.")).toBe(false);
    expect(alone.button("Generate")?.props).toMatchObject({
      disabled: true,
      title: "Open the project to generate",
    });
    harness().unmount();
    const generate = vi.fn();
    let status: "none" | "ready" | "busy" = "ready";
    const shown = form(written, {
      get changes() {
        return { status, send: () => {}, open: () => {}, generate };
      },
    });
    expect(shown.button("Generate")?.props.disabled).toBe(false);
    invoke(shown.button("Generate")?.props.onClick);
    expect(generate).toHaveBeenCalledWith("design");
    // While the assistant works, Generate waits.
    status = "busy";
    expect(shown.button("Generate")?.props.disabled).toBe(true);
  });
});

describe("Specs api", () => {
  it("calls the Specs plugin and keeps one adapter per client", async () => {
    const client = {
      pluginCall: vi.fn(async () => ({})),
      openWebLink: vi.fn(async () => true),
    };
    const api = specsApi(client as never);
    expect(specsApi(client as never)).toBe(api);
    await api.list(identity);
    await api.listAll({ databaseEpoch: 3 });
    await api.get({ ...identity, id: first.id });
    await api.approve({ ...identity, id: first.id, revision: 4, step: "intent" });
    await api.ofWorkflow({ databaseEpoch: 3, workflowId: first.id });
    await api.delete({ ...identity, id: first.id });
    await api.openWebLink({ url: "https://example.com" } as never);
    expect(client.pluginCall.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
      ["specs", "list"],
      ["specs", "listAll"],
      ["specs", "get"],
      ["specs", "approve"],
      ["specs", "ofWorkflow"],
      ["specs", "delete"],
    ]);
    expect(client.openWebLink).toHaveBeenCalled();
  });
});

describe("Specs page with the spec assistant", () => {
  it("offers the open spec's assistant to the Ask drawer, with no chat column", async () => {
    const chat = chatPort();
    const page = setup({ chat });
    await page.load();
    // The list has no spec, so no assistant.
    expect(chat.bar).not.toHaveBeenCalled();
    const tree = await openFromList(page);
    // The spec goes to the one assistant by its project folder, with the person's own steps.
    expect(chat.bar).toHaveBeenLastCalledWith(APP, first.id, {
      title: first.title,
      actions: [expect.objectContaining({ id: "specs-approve", label: "Approve Requirements" })],
    });
    // The assistant shows in the Ask drawer, so the page keeps one column and one scroll.
    expect(tree.some((node) => String(node.props.className ?? "").includes("specs-chat"))).toBe(
      false,
    );
    expect(tree.find((node) => node.props["aria-label"] === "Specs")?.props.className).toBe(
      "specs-page specs-page--scroll",
    );
  });

  it("offers the assistant for a project that is not loaded, by its folder", async () => {
    const chat = chatPort();
    const page = setup({
      api: { get: vi.fn(async () => approvedIntent) },
      open: false,
      snapshot: {
        knownProjects: [{ id: projectId, path: "/code/app", openedAt: "2026-12-01T00:00:00.000Z" }],
      },
      chat,
    });
    await openFromList(page);
    expect(chat.bar).toHaveBeenLastCalledWith(APP, first.id, { title: first.title, actions: [] });
    expect(page.primary()?.label).toBe("Write with assistant");
  });

  it("asks the assistant to write the next step when it is not written", async () => {
    const chat = chatPort();
    const page = setup({ api: { get: vi.fn(async () => approvedIntent) }, chat });
    await openFromList(page);
    expect(page.title()?.state).toBe("Requirements not written");
    expect(page.primary()?.label).toBe("Write with assistant");
    page.primary()?.run();
    await settle();
    expect(chat.send).toHaveBeenCalledWith(
      APP,
      first.id,
      renderSpecWriteStep({ specId: first.id, title: "Inbox alerts", step: "requirements" }),
    );
    // A spec with no chat yet starts one, which opens in the Ask drawer.
    chat.state.status = "none";
    await page.load();
    page.primary()?.run();
    await settle();
    expect(chat.start).toHaveBeenCalledWith(APP, first.id);
  });

  it("generates a step through the spec's chat, starting it first when there is none", async () => {
    const chat = chatPort();
    const page = setup({ chat });
    await openFromList(page);
    const changes = () => page.find(SpecView)?.changes as Parameters<typeof SpecView>[0]["changes"];
    invoke(changes()?.generate, "requirements");
    await settle();
    expect(chat.send).toHaveBeenLastCalledWith(
      APP,
      first.id,
      renderSpecWriteStep({ specId: first.id, title: first.title, step: "requirements" }),
    );
    // No chat yet: Generate starts one, waits, and asks once it is ready.
    chat.send.mockClear();
    chat.state.status = "none";
    await page.load();
    invoke(changes()?.generate, "requirements");
    await settle();
    expect(chat.start).toHaveBeenCalledWith(APP, first.id);
    expect(chat.send).not.toHaveBeenCalled();
    page.render();
    expect(changes()?.status).toBe("busy");
    chat.state.status = "ready";
    page.render();
    await settle();
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send).toHaveBeenCalledWith(
      APP,
      first.id,
      renderSpecWriteStep({ specId: first.id, title: first.title, step: "requirements" }),
    );
  });

  it("opens the assistant from the menu while a step waits for approval", async () => {
    const chat = chatPort();
    const page = setup({ chat });
    await openFromList(page);
    expect(page.menu().map((props) => props.itemText)).toEqual(["Write with assistant", "Delete"]);
    invoke(page.item("Write with assistant")?.onClick);
    await settle();
    expect(chat.start).toHaveBeenCalledWith(APP, first.id);
    expect(chat.send).not.toHaveBeenCalled();
  });

  it("asks for changes to a written step", async () => {
    const chat = chatPort();
    const page = setup({ chat });
    await openFromList(page);
    const changes = () => page.find(SpecView)?.changes as Parameters<typeof SpecView>[0]["changes"];
    invoke(changes()?.send, "intent", "Name the alerts.");
    await settle();
    expect(chat.send).toHaveBeenCalledWith(
      APP,
      first.id,
      renderSpecReviseStep(
        { specId: first.id, title: first.title, step: "intent" },
        "Name the alerts.",
      ),
    );
    expect(changes()?.status).toBe("ready");
    // With no chat yet, Edit opens one.
    chat.state.status = "none";
    await page.load();
    invoke(changes()?.open);
    await settle();
    expect(chat.start).toHaveBeenCalledWith(APP, first.id);
  });

  it("resyncs every out-of-date step through the spec's chat", async () => {
    const stale: Spec = {
      ...first,
      steps: {
        ...first.steps,
        design: { status: "draft", outdated: true },
        plan: { status: "draft", outdated: true },
      },
    };
    const chat = chatPort();
    const page = setup({ api: { get: vi.fn(async () => stale) }, chat });
    await openFromList(page);
    expect(page.menu().map((props) => props.itemText)).toEqual([
      "Resync",
      "Write with assistant",
      "Delete",
    ]);
    invoke(page.item("Resync")?.onClick);
    await settle();
    expect(chat.send).toHaveBeenCalledWith(
      APP,
      first.id,
      renderSpecResync({ specId: first.id, title: first.title }, ["design", "plan"]),
    );
    // Resync waits while the chat works.
    chat.state.status = "busy";
    await page.load();
    expect(page.item("Resync")?.disabled).toBe(true);
  });

  it("offers Resync only when a step is out of date and the spec has a chat", async () => {
    const page = setup({ chat: chatPort() });
    await openFromList(page);
    expect(page.item("Resync")).toBeUndefined();
    const stale: Spec = {
      ...first,
      steps: { ...first.steps, requirements: { status: "draft", outdated: true } },
    };
    // A second page needs a fresh hook runtime.
    harness().unmount();
    const without = setup({ api: { get: vi.fn(async () => stale) } });
    await openFromList(without);
    expect(without.item("Resync")).toBeUndefined();
    expect(without.item("Delete")).toBeDefined();
  });

  it("names the failure when the chat cannot take a request", async () => {
    const chat = chatPort();
    chat.send.mockRejectedValue(new Error("The spec chat is busy."));
    chat.start.mockRejectedValue(new Error("Code60 could not start the chat."));
    const page = setup({ api: { get: vi.fn(async () => approvedIntent) }, chat });
    await openFromList(page);
    page.primary()?.run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not send the request to the chat. The spec chat is busy.",
    });
    chat.state.status = "busy";
    await page.load();
    page.primary()?.run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not open the assistant. Code60 could not start the chat.",
    });
  });
});
