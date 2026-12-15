import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AllProjectTasks,
  type AllSpecs,
  FACTORY_DEFAULT_SETTINGS,
  renderSpecReviseStep,
  renderSpecWriteRest,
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

import { Link, ProgressIndicator } from "@carbon/react";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { PageTitle } from "../src/renderer/page-title.js";
import {
  SpecPullRequest,
  SpecTabs,
  SpecWorkflow,
} from "../src/renderer/plugins/specs/spec-overview.js";
import { type SpecsApi, specsApi } from "../src/renderer/plugins/specs/specs-api.js";
import {
  type SpecChatStatus,
  SpecList,
  SpecsPage,
  SpecView,
  type SpecWork,
  type SpecWorkflowView,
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
  context: [],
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
/** All four steps written, and the spec not approved yet. */
const written: Spec = {
  ...runnable,
  steps: {
    intent: { status: "draft" },
    requirements: { status: "draft" },
    design: { status: "draft" },
    plan: { status: "draft" },
  },
};
/** The intent is written and the requirements are not yet. */
const approvedIntent: Spec = {
  ...first,
  requirements: [],
  steps: { ...first.steps, requirements: { status: "empty" } },
};
const other = "01900000-0000-4000-8000-000000000021";
/** A spec as the list of every project's specs names it: in `project`, by default the app. */
const summary = (
  { id, title, steps, revision, updatedAt, context }: Spec,
  project = projectId,
) => ({
  id,
  title,
  steps,
  revision,
  updatedAt,
  contextItems: context.length,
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
  workflow?: SpecWorkflowView;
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
          workflow: props.workflow,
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
    expect(tree.some((node) => node.type === "p")).toBe(false);
    const open = tree.find((node) => text(node) === "Open Project" && "onClick" in node.props);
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
        state: "Design not written",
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
    expect(page.title()?.state).toBe("Design not written");
  });

  it("approves the spec at the revision the person saw, and offers nothing beside the chat", async () => {
    const chat = chatPort();
    const page = setup({ chat, work: { resume: vi.fn() } });
    const tree = await openFromList(page);
    expect(chat.bar).toHaveBeenLastCalledWith(APP, first.id, { title: first.title });
    // Continue is only for a spec in Needs attention.
    expect(tree.some((node) => text(node) === "Continue" && "onClick" in node.props)).toBe(false);
    invoke(page.find(SpecView)?.onApprove);
    await settle();
    expect(page.api.approve).toHaveBeenCalledWith({ ...identity, id: first.id, revision: 4 });
  });

  it("says why when approval fails", async () => {
    const page = setup({
      api: {
        approve: vi.fn(async () => {
          throw new Error("The chat changed this spec.");
        }),
      },
    });
    await openFromList(page);
    invoke(page.find(SpecView)?.onApprove);
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not approve the spec. The chat changed this spec.",
    });
  });

  it("offers Continue on the page for a spec in Needs attention", async () => {
    const resume = vi.fn(async () => ({}));
    const page = setup({
      api: { task: vi.fn(taskIn("factory-attention", true)) },
      work: { resume },
    });
    const tree = await openFromList(page);
    const button = tree.find((node) => text(node) === "Continue" && "onClick" in node.props);
    invoke(button?.props.onClick);
    await settle();
    expect(resume).toHaveBeenCalledWith({ ...identity, taskId, revision: 1 });
  });

  it("offers no actions in the spec's header", async () => {
    const page = setup({ chat: chatPort() });
    await openFromList(page);
    expect(page.title()?.primaryAction).toBeUndefined();
    expect(page.title()?.actionBarItems).toBeUndefined();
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
    const workflow = vi.fn((id: string, shown: boolean) => `workflow ${id} ${shown}`);
    const page = setup({
      api: {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(runnable)] })),
        get: vi.fn(async () => runnable),
        task: vi.fn(taskIn(status, true)),
        readWorkflow: vi.fn(async () => ({ record })),
      },
      focus: { project: projectId, specId: runnable.id },
      workflow,
      work: { factory },
    });
    return { page, factory, workflow };
  };

  it("opens a spec in review on its pull request", async () => {
    const { page, factory } = withFactory("factory-review", 8);
    await page.load();
    expect(factory).toHaveBeenCalledWith(identity);
    expect(page.title()?.state).toBe("In review");
    expect(page.find(SpecTabs)).toMatchObject({
      tab: "pull-request",
      shown: ["spec", "workflow", "pull-request", "activity"],
    });
    expect(page.find(SpecPullRequest)).toMatchObject({ item: { pull: 8 } });
  });

  it("shows the workflow's full view on the Workflow tab the person chooses", async () => {
    const { page, workflow } = withFactory("factory-review", 8);
    await page.load();
    invoke(page.find(SpecTabs)?.onTab, "workflow");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("workflow");
    expect(workflow).toHaveBeenLastCalledWith(workflowId, true);
    expect(page.find(SpecWorkflow)).toMatchObject({
      item: { workflowId, attempts: 1 },
      view: `workflow ${workflowId} true`,
    });
  });

  it("opens on the Workflow tab while the spec builds, with no header action", async () => {
    const { page } = withFactory("factory-building");
    await page.load();
    expect(page.title()?.state).toBe("Building");
    expect(page.find(SpecTabs)).toMatchObject({
      tab: "workflow",
      shown: ["spec", "workflow", "activity"],
    });
    expect(page.title()?.primaryAction).toBeUndefined();
  });

  it("opens on the tab a workflow link asks for", async () => {
    const { page } = withFactory("factory-review", 8);
    page.view.focus = { project: projectId, specId: runnable.id, tab: "workflow" } as never;
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("workflow");
  });

  it("shows a draft's Spec and Activity only, keeping the tab the person chose", async () => {
    const page = setup({ work: { factory: vi.fn(async () => ({ items: [] }) as never) } });
    await openFromList(page);
    expect(page.find(SpecTabs)).toMatchObject({ tab: "spec", shown: ["spec", "activity"] });
    invoke(page.find(SpecTabs)?.onTab, "activity");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("activity");
    // A tab that is not shown falls back to Spec.
    invoke(page.find(SpecTabs)?.onTab, "workflow");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("spec");
  });
});

describe("Spec view", () => {
  it("approves the whole spec from the plan's heading row", () => {
    const onApprove = vi.fn();
    const tree = elements(
      harness().render(() =>
        SpecView({ spec: written, busy: false, openLink: async () => true, onApprove }),
      ),
    );
    const approve = tree.filter((node) => text(node) === "Approve spec" && "onClick" in node.props);
    expect(approve).toHaveLength(1);
    invoke(approve[0]?.props.onClick);
    expect(onApprove).toHaveBeenCalledWith();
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
    // The step offers Edit beside Next; no step is approved on its own.
    expect(view().filter((node) => text(node) === "Next")).toHaveLength(1);
    expect(view().filter((node) => text(node).startsWith("Approve"))).toHaveLength(0);
    const asks = () => view().filter((node) => text(node) === "Edit" && "onClick" in node.props);
    expect(asks()).toHaveLength(1);
    // Back to the intent, which takes changes too.
    invoke(view().find((node) => text(node) === "Back" && "onClick" in node.props)?.props.onClick);
    invoke(asks()[0]?.props.onClick);
    const area = view().find((node) => node.props.labelText === "Changes to intent");
    expect(area).toBeDefined();
    const send = () => view().find((node) => text(node) === "Submit");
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

  it("opens on the step written last, goes back to any step and forward to the next one to write", () => {
    const shown = form(first);
    // Requirements is the last step written; it offers Next, and nothing to approve.
    expect(shown.heading()).toBe("Requirements");
    expect(shown.progress()?.currentIndex).toBe(1);
    expect(shown.button("Next")).toBeDefined();
    expect(shown.button("Approve spec")).toBeUndefined();
    // Plan waits for Design: the indicator ignores it.
    invoke(shown.progress()?.onChange, 3);
    expect(shown.heading()).toBe("Requirements");
    invoke(shown.button("Back")?.props.onClick);
    expect(shown.heading()).toBe("Intent");
    expect(shown.button("Back")?.props.disabled).toBe(true);
    // A written step says nothing about approval.
    expect(shown.view().some((node) => text(node) === "Approved")).toBe(false);
    invoke(shown.button("Next")?.props.onClick);
    expect(shown.heading()).toBe("Requirements");
    // Design is next to write: it can be opened, and has no Next of its own.
    invoke(shown.button("Next")?.props.onClick);
    expect(shown.heading()).toBe("Design");
    expect(shown.button("Next")).toBeUndefined();
    invoke(shown.progress()?.onChange, 0);
    expect(shown.heading()).toBe("Intent");
  });

  it("approves the spec in place on the plan, once all four steps are written", () => {
    const shown = form(written);
    expect(shown.heading()).toBe("Plan");
    // Earlier steps offer Next, never an approval of their own.
    invoke(shown.button("Back")?.props.onClick);
    expect(shown.heading()).toBe("Design");
    expect(shown.button("Approve spec")).toBeUndefined();
    invoke(shown.button("Next")?.props.onClick);
    invoke(shown.button("Approve spec")?.props.onClick);
    expect(shown.onApprove).toHaveBeenCalledTimes(1);
    shown.change({ ...runnable, revision: runnable.revision + 1 });
    // The form stays on the plan, with nothing left to approve.
    expect(shown.heading()).toBe("Plan");
    expect(shown.button("Approve spec")).toBeUndefined();
    // A later change to a step asks for approval again.
    shown.change({
      ...runnable,
      revision: runnable.revision + 2,
      steps: { ...runnable.steps, plan: { status: "draft" } },
    });
    expect(shown.button("Approve spec")).toBeDefined();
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
    // With no assistant, Generate and Generate full spec say why they are off.
    const alone = form(first);
    invoke(alone.button("Next")?.props.onClick);
    expect(alone.heading()).toBe("Design");
    expect(alone.view().some((node) => text(node) === "Not written yet.")).toBe(false);
    for (const label of ["Generate", "Generate full spec"])
      expect(alone.button(label)?.props).toMatchObject({ disabled: true, title: "Project closed" });
    harness().unmount();
    const generate = vi.fn();
    let status: "none" | "ready" | "busy" = "ready";
    const shown = form(first, {
      get changes() {
        return { status, send: () => {}, open: () => {}, generate };
      },
    });
    // A written step offers the rest of the spec in one turn.
    expect(shown.heading()).toBe("Requirements");
    invoke(shown.button("Generate full spec")?.props.onClick);
    expect(generate).toHaveBeenLastCalledWith("rest");
    invoke(shown.button("Next")?.props.onClick);
    expect(shown.button("Generate")?.props.disabled).toBe(false);
    invoke(shown.button("Generate")?.props.onClick);
    expect(generate).toHaveBeenLastCalledWith("design");
    invoke(shown.button("Generate full spec")?.props.onClick);
    expect(generate).toHaveBeenLastCalledWith("rest");
    // While the assistant works, both wait.
    status = "busy";
    expect(shown.button("Generate")?.props.disabled).toBe(true);
    expect(shown.button("Generate full spec")?.props.disabled).toBe(true);
    harness().unmount();
    // With only the plan left to write, Generate is the whole of it.
    const last = form({
      ...written,
      plan: null,
      steps: { ...written.steps, plan: { status: "empty" } },
    });
    invoke(last.button("Next")?.props.onClick);
    expect(last.heading()).toBe("Plan");
    expect(last.button("Generate")).toBeDefined();
    expect(last.button("Generate full spec")).toBeUndefined();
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
    await api.approve({ ...identity, id: first.id, revision: 4 });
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
    // The spec goes to the one assistant by its project folder.
    expect(chat.bar).toHaveBeenLastCalledWith(APP, first.id, { title: first.title });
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
    expect(chat.bar).toHaveBeenLastCalledWith(APP, first.id, { title: first.title });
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
    // Generate full spec names every step left to write.
    const rest = renderSpecWriteRest({ specId: first.id, title: first.title }, ["design", "plan"]);
    expect(rest).toContain("the design and plan");
    invoke(changes()?.generate, "rest");
    await settle();
    expect(chat.send).toHaveBeenLastCalledWith(APP, first.id, rest);
    // No chat yet: Generate starts one, waits, and asks once it is ready.
    chat.send.mockClear();
    chat.state.status = "none";
    await page.load();
    invoke(changes()?.generate, "rest");
    await settle();
    expect(chat.start).toHaveBeenCalledWith(APP, first.id);
    expect(chat.send).not.toHaveBeenCalled();
    page.render();
    expect(changes()?.status).toBe("busy");
    chat.state.status = "ready";
    page.render();
    await settle();
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send).toHaveBeenCalledWith(APP, first.id, rest);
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

  it("names the failure when the chat cannot take a request", async () => {
    const chat = chatPort();
    chat.send.mockRejectedValue(new Error("The spec chat is busy."));
    chat.start.mockRejectedValue(new Error("Code60 could not start the chat."));
    const page = setup({ api: { get: vi.fn(async () => approvedIntent) }, chat });
    await openFromList(page);
    const changes = () => page.find(SpecView)?.changes as Parameters<typeof SpecView>[0]["changes"];
    invoke(changes()?.generate, "requirements");
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not send the request to the chat. The spec chat is busy.",
    });
    chat.state.status = "none";
    await page.load();
    invoke(changes()?.open);
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not open the assistant. Code60 could not start the chat.",
    });
  });
});
