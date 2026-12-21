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
  return { ...actual, ...runtime.current.hooks, useEffectEvent: (callback: unknown) => callback };
});

import { MenuItem, Tabs } from "@carbon/react";
import type { PrimaryPageAction } from "../src/renderer/content-page-header.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { PageTitle } from "../src/renderer/page-title.js";
import type { TrajectoryPlace } from "../src/renderer/plugins/spec-trajectory.js";
import { taskSpecs } from "../src/renderer/plugins/spec-work.js";
import { CapabilityFiles } from "../src/renderer/plugins/specs/capability-files.js";
import {
  SpecActivity,
  SpecAttention,
  SpecDeploy,
  SpecPullRequest,
  SpecStage,
  SpecTabs,
  SpecWorkflow,
} from "../src/renderer/plugins/specs/spec-overview.js";
import { type SpecsApi, specsApi } from "../src/renderer/plugins/specs/specs-api.js";
import {
  type SpecContextControls,
  SpecContextPanel,
} from "../src/renderer/plugins/specs/specs-context.js";
import {
  BuildAmendment,
  renderSpecDetails,
  type SpecChatStatus,
  SpecList,
  SpecsPage,
  SpecView,
  type SpecWork,
  type SpecWorkflowView,
} from "../src/renderer/plugins/specs/specs-page.js";
import { FactoryQueueDialog } from "../src/renderer/plugins/tasks/queue-dialog.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { type SpecChatContext, specChat } from "../src/renderer/spec-chat.js";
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
/** A tree's elements, with each stage's actions, which sit in a prop beside its heading. */
const withActions = (node: unknown): Node[] =>
  elements(node).flatMap((each) =>
    each.props.actions ? [each, ...withActions(each.props.actions)] : [each],
  );
/** Where a spec is on its trajectory. */
const placed = (
  stage: TrajectoryPlace["stage"],
  over: Partial<TrajectoryPlace> = {},
): TrajectoryPlace => ({ stage, stalled: false, byHand: false, ...over });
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

/** A fake of the application's Work Owners; `state` changes what the next render sees. */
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
  focus?: { project: string; specId: string; tab?: string; play?: boolean };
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
  const view = { active: true, focus: props.focus };
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        SpecsPage({
          api: api as SpecsApi,
          snapshot,
          active: view.active,
          focus: view.focus as never,
          onOpenProject,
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
  /** Advance action beside the spec tabs. */
  const play = () => find(SpecTabs)?.advance as PrimaryPageAction | undefined;
  /** The list shown when no spec is chosen. */
  const list = () => find(SpecList) as { rows: { title: string }[]; onOpen(id: string): void };
  return {
    api,
    view,
    onOpenProject,
    render,
    load,
    find,
    title,
    play,
    list,
  };
}

/** Opens `specId` from the list, as a person does. */
async function openFromList(page: ReturnType<typeof setup>, specId = first.id) {
  await page.load();
  invoke(page.list()?.onOpen, specId);
  return page.load();
}

describe("Single spec details", () => {
  const project = { projectId: "01900000-0000-4000-8000-000000000021", databaseEpoch: 7 };
  const client = () => ({ pluginCall: vi.fn(), workflow: vi.fn(), openWebLink: vi.fn() });
  const spec = first;
  it("targets the supplied project, epoch, spec and revision on a context change", async () => {
    const transport = client();
    transport.pluginCall.mockResolvedValue(spec);
    const note = {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "note" as const,
      title: "Support call notes",
      text: "Customers miss alerts.",
      addedAt: at,
      updatedAt: at,
    };
    const view = renderSpecDetails({
      project,
      spec: { ...spec, context: [note] },
      place: placed("intent"),
      onTab: vi.fn(),
      api: specsApi(transport),
      choice: "context",
    });
    const panel = elements(view).find((node) => node.type === SpecContextPanel);
    const controls = panel?.props.controls as SpecContextControls;
    await controls.remove(note.id);
    expect(transport.pluginCall).toHaveBeenCalledExactlyOnceWith("specs", "removeContext", {
      ...project,
      id: spec.id,
      revision: spec.revision,
      itemId: note.id,
    });
  });

  it("opens a Projects request on the full Specs page in the requested project", async () => {
    const transport = client();
    let focus: React.ComponentProps<typeof SpecsPage>["focus"];
    taskSpecs(transport, (project, specId, play) => {
      focus = { project, specId, play };
    }).open({ project: project.projectId, specId: spec.id });
    transport.pluginCall
      .mockResolvedValueOnce({ specs: [{ ...spec, projectId: project.projectId }] })
      .mockResolvedValueOnce(spec);
    const snapshot = {
      databaseEpoch: project.databaseEpoch,
      knownProjects: [
        { id: "active", instanceId: "active", path: "/code/active", loaded: { active: true } },
        { id: project.projectId, path: "/code/selected" },
      ],
    } as unknown as React.ComponentProps<typeof SpecsPage>["snapshot"];
    const page = () =>
      harness().render(() =>
        SpecsPage({
          api: specsApi(transport),
          active: true,
          focus,
          snapshot,
          onOpenProject: vi.fn(),
        }),
      );
    await expect
      .poll(() => elements(page()).find((node) => node.type === SpecView)?.props.spec)
      .toEqual(spec);
    expect(transport.pluginCall).toHaveBeenCalledWith("specs", "get", {
      ...project,
      id: spec.id,
    });
    const tree = elements(page());
    expect(tree.find((node) => node.type === "main")?.props["aria-label"]).toBe("Specs");
    expect(tree.some((node) => node.type === SpecList)).toBe(false);
  });
});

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
        state: "Active",
        updatedAt: second.updatedAt,
      },
      {
        id: first.id,
        title: "Inbox alerts",
        project: "app",
        state: "Needs approval",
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
    // It opens on the stage it is in: its design is next to write.
    expect(page.find(SpecView)).toMatchObject({ spec: second, busy: false, step: "intent" });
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

  it("keeps the spec title free of breadcrumbs and delivery status", async () => {
    const page = setup();
    await openFromList(page);
    expect(page.title()?.breadcrumbs).toBe(false);
    expect(page.title()?.state).toBeUndefined();
  });

  /** A page open on a spec whose four steps are written and wait for approval. */
  const openWritten = async (setupWith: Setup = {}) => {
    const page = setup({
      ...setupWith,
      api: {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(written)] })),
        get: vi.fn(async () => written),
        ...setupWith.api,
      },
    });
    await openFromList(page, written.id);
    return page;
  };

  it.each(["approved", "declined"] as const)(
    "sends the %s choice from chat for the displayed proposal only",
    async (choice) => {
      const decideAmendment = vi.fn(async () => true);
      const amendment = {
        phase: "pending" as const,
        id: "proposal",
        revision: written.revision,
        base: 2,
        workflowId: "build",
      };
      const page = await openWritten({
        chat: chatPort(),
        api: {
          decideAmendment,
          task: async (request) => ({
            ...(await taskIn("factory-building", true)(request)),
            lastApproved: { intent: "Before", requirements: "Old" },
          }),
        },
        work: {
          factory: async () => ({
            enabled: true,
            revision: 1,
            settings: FACTORY_DEFAULT_SETTINGS,
            items: [{ taskId, specId: written.id, building: true, amendment }],
          }),
        },
      });
      expect(page.play()).toBeUndefined();
      const panel = page.find(BuildAmendment);
      expect(panel?.previous).toMatchObject({ intent: "Before" });
      if (!panel) throw new Error("Missing decision in Work Owner panel");
      (panel.decide as (choice: string) => void)(choice);
      await settle();
      expect(decideAmendment).toHaveBeenCalledExactlyOnceWith({
        ...identity,
        id: written.id,
        revision: written.revision,
        proposal: "proposal",
        choice,
      });
      expect(page.api.approve).not.toHaveBeenCalled();
    },
  );

  it("approves the spec with play, at the revision the person saw", async () => {
    const chat = chatPort();
    const page = await openWritten({ chat, work: { resume: vi.fn() } });
    expect(chat.bar).toHaveBeenLastCalledWith(APP, written.id, { title: written.title });
    expect(page.title()?.state).toBeUndefined();
    expect(page.play()).toMatchObject({ label: "Next: Approve spec", disabled: false });
    page.play()?.run();
    await settle();
    expect(page.api.approve).toHaveBeenCalledWith({ ...identity, id: written.id, revision: 4 });
  });

  it("approves the reviewed outcome and queues the fresh task when queueing is manual", async () => {
    const queue = vi.fn(async () => ({}));
    const task = vi.fn(taskIn("spec", true));
    const page = await openWritten({
      api: { task, approve: vi.fn(async () => ({ ...written, revision: 5 })) },
      work: { queue },
    });
    expect(page.play()?.label).toBe("Next: Approve and queue");
    task.mockImplementation(taskIn("ready", true));
    page.play()?.run();
    await settle();
    expect(queue).toHaveBeenCalledWith({ ...identity, taskId, revision: 1, approvedRevision: 5 });
  });

  it("groups approval for later with queueing and leaves the approved task out of the queue", async () => {
    const queue = vi.fn();
    const page = await openWritten({ work: { queue } });
    expect(page.title()?.actions).toBeUndefined();
    const option = page.play()?.alternatives?.items[0];
    expect(option?.label).toBe("Approve now, queue later");
    option?.run();
    await settle();
    expect(page.api.approve).toHaveBeenCalledExactlyOnceWith({
      ...identity,
      id: written.id,
      revision: 4,
    });
    expect(queue).not.toHaveBeenCalled();
  });
  it("says why when approval fails", async () => {
    const page = await openWritten({
      api: {
        approve: vi.fn(async () => {
          throw new Error("The chat changed this spec.");
        }),
      },
    });
    page.play()?.run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not complete approval. The chat changed this spec.",
    });
  });

  it("continues a spec in Needs attention with play, from the stage where it stopped", async () => {
    const resume = vi.fn(async () => ({}));
    const page = setup({
      api: { task: vi.fn(taskIn("factory-attention", true)) },
      work: { resume },
    });
    await openFromList(page);
    // With nothing recorded of where it stopped, it stopped while building.
    expect(page.title()?.state).toBeUndefined();
    expect(page.play()).toMatchObject({ label: "Next: Continue", disabled: false });
    page.play()?.run();
    await settle();
    expect(resume).toHaveBeenCalledWith({ ...identity, taskId, revision: 1 });
  });

  it("offers the next step beside the tabs and leaves the header clear when blocked", async () => {
    const page = setup({ api: { get: vi.fn(async () => approvedIntent) }, chat: chatPort() });
    await openFromList(page);
    expect(page.play()).toMatchObject({
      id: "spec-play",
      label: "Next: Write requirements",
      icon: "play--filled",
      disabled: false,
    });
    expect(page.title()?.actionBarItems).toBeUndefined();
    expect(page.title()?.actions).toBeUndefined();
    harness().unmount();
    // Without the spec's Work Owner, writing waits for its project.
    const closed = setup({ api: { get: vi.fn(async () => approvedIntent) } });
    await openFromList(closed);
    expect(closed.play()).toBeUndefined();
    expect(closed.title()?.actionBarItems).toBeUndefined();
    harness().unmount();
    // While the assistant writes, play waits.
    const busy = setup({ api: { get: vi.fn(async () => approvedIntent) }, chat: chatPort("busy") });
    await openFromList(busy);
    expect(busy.play()).toBeUndefined();
    expect(busy.title()?.actionBarItems).toBeUndefined();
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
  it("keeps Draft inside Delivery and selects later stages by their own id", () => {
    const selected: string[] = [];
    const tree = harness().render(() =>
      SpecTabs({
        tab: "ready",
        shown: ["intent", "delivery", "ready", "factory-queued"],
        place: placed("ready"),
        onTab: (tab) => selected.push(tab),
        children: null,
      }),
    );
    const [sections, stages] = elements(tree).filter((node) => node.type === Tabs);
    expect(sections?.props.selectedIndex).toBe(1);
    expect(stages?.props.selectedIndex).toBe(1);
    invoke(stages?.props.onChange, { selectedIndex: 0 });
    invoke(stages?.props.onChange, { selectedIndex: 2 });
    expect(selected).toEqual(["delivery", "factory-queued"]);
  });

  const workflowId = "01900000-0000-4000-8000-000000000077";
  const record = {
    id: workflowId,
    definition: { tasks: [] },
    snapshot: { status: "running", tasks: [], accepted: [] },
  } as unknown as WorkflowRecord;
  const STAGES = [
    "intent",
    "ready",
    "factory-queued",
    "factory-building",
    "factory-review",
    "factory-deploying",
    "done",
  ];
  const withFactory = (
    status: SpecTask["status"],
    pull?: number,
    item: Record<string, unknown> = {},
    work: SpecWork = {},
  ) => {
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
          ...item,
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
      work: { factory: factory as never, ...work },
    });
    return { page, factory, workflow };
  };

  it("opens a spec in review on In review, with its pull request", async () => {
    const { page, factory } = withFactory("factory-review", 8);
    await page.load();
    expect(factory).toHaveBeenCalledWith(identity);
    expect(page.title()?.state).toBeUndefined();
    // Every stage is a tab, in line order, then Activity and Context.
    expect(page.find(SpecTabs)).toMatchObject({
      tab: "factory-review",
      shown: [
        ...STAGES,
        "requirements",
        "design",
        "plan",
        "files",
        "delivery",
        "activity",
        "context",
      ],
      place: placed("factory-review"),
    });
    expect(page.find(SpecStage)).toMatchObject({ stage: "factory-review" });
    expect(page.find(SpecPullRequest)).toMatchObject({ item: { pull: 8 } });
    expect(page.find(SpecAttention)).toBeUndefined();
    expect(page.play()).toBeUndefined();
    expect(page.title()?.actionBarItems).toBeUndefined();
  });

  it("shows the workflow's spec view on the Building tab the person chooses", async () => {
    const { page, workflow } = withFactory("factory-review", 8);
    await page.load();
    invoke(page.find(SpecTabs)?.onTab, "factory-building");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("factory-building");
    expect(workflow).toHaveBeenLastCalledWith(workflowId, true, "spec");
    expect(page.find(SpecWorkflow)).toMatchObject({
      item: { workflowId, attempts: 1 },
      view: `workflow ${workflowId} true`,
    });
    expect(page.find(SpecPullRequest)).toBeUndefined();
  });

  it("opens on Building while the spec builds, with play off", async () => {
    const { page } = withFactory("factory-building");
    await page.load();
    expect(page.title()?.state).toBeUndefined();
    expect(page.find(SpecTabs)).toMatchObject({ tab: "factory-building" });
    expect(page.play()).toBeUndefined();
    expect(page.title()?.actionBarItems).toBeUndefined();
  });

  it("opens a workflow link's spec on Building, where its workflow is shown", async () => {
    const { page } = withFactory("factory-review", 8);
    page.view.focus = { project: projectId, specId: runnable.id, tab: "workflow" };
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("factory-building");
  });

  it("takes an Intent attachment directly to its own Files editor", async () => {
    const attachment = {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "note" as const,
      title: "Fees",
      text: "Details",
      fileName: "Fees.md",
      fileDigest: "a".repeat(64),
      addedAt: at,
      updatedAt: at,
    };
    const page = setup({ api: { get: vi.fn(async () => ({ ...first, context: [attachment] })) } });
    await openFromList(page);
    expect(page.find(SpecContextPanel)).toMatchObject({ context: [attachment] });
    invoke(page.find(SpecContextPanel)?.openFile, attachment.fileName);
    await page.load();
    expect(page.find(CapabilityFiles)).toMatchObject({
      id: first.id,
      initialPath: attachment.fileName,
    });
    invoke(page.find(SpecTabs)?.onTab, "intent");
    await page.load();
    invoke(page.find(SpecTabs)?.onTab, "files");
    await page.load();
    expect(page.find(CapabilityFiles)?.initialPath).toBeUndefined();
  });

  it("opens every tab of a draft, reached or not, keeping the tab the person chose", async () => {
    const page = setup({ work: { factory: vi.fn(async () => ({ items: [] }) as never) } });
    await openFromList(page);
    expect(page.find(SpecTabs)).toMatchObject({ tab: "intent", place: placed("intent") });
    invoke(page.find(SpecTabs)?.onTab, "activity");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("activity");
    expect(page.find(SpecActivity)).toBeDefined();
    expect(page.find(SpecView)).toBeUndefined();
    // A stage the spec has not reached opens too.
    invoke(page.find(SpecTabs)?.onTab, "factory-review");
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("factory-review");
    expect(page.find(SpecStage)).toMatchObject({ stage: "factory-review" });
    expect(page.find(SpecPullRequest)).toMatchObject({ item: undefined });
    // An earlier step is read on its own tab.
    invoke(page.find(SpecTabs)?.onTab, "intent");
    await page.load();
    expect(page.find(SpecView)).toMatchObject({ step: "intent", place: placed("intent") });
    // Context has its own tab, with the spec's identity and revision behind its changes.
    invoke(page.find(SpecTabs)?.onTab, "context");
    await page.load();
    expect(page.find(SpecContextPanel)).toMatchObject({ context: [], active: true });
    expect(page.find(SpecView)).toBeUndefined();
  });

  it("opens a spec that needs attention on the stage where it stopped, with why", async () => {
    const resume = vi.fn(async () => ({}));
    const { page } = withFactory("factory-attention", 8, { stoppedAt: "repair" }, { resume });
    await page.load();
    expect(page.title()?.state).toBeUndefined();
    expect(page.find(SpecTabs)).toMatchObject({
      tab: "factory-review",
      place: placed("factory-review", { stalled: true }),
    });
    expect(page.find(SpecAttention)).toMatchObject({ item: { stoppedAt: "repair" } });
    expect(page.find(SpecPullRequest)).toBeDefined();
    expect(page.play()).toMatchObject({ label: "Next: Continue", disabled: false });
    // Only that stage says why: another stage's tab does not.
    invoke(page.find(SpecTabs)?.onTab, "factory-building");
    await page.load();
    expect(page.find(SpecAttention)).toBeUndefined();
    expect(page.find(SpecWorkflow)).toBeDefined();
  });

  it("shows the merge on Deploying and on Done", async () => {
    const deploying = withFactory("factory-deploying", 8, { stage: "deploy" });
    await deploying.page.load();
    expect(deploying.page.title()?.state).toBeUndefined();
    expect(deploying.page.find(SpecDeploy)).toMatchObject({ item: { pull: 8 } });
    expect(deploying.page.play()).toBeUndefined();
    expect(deploying.page.title()?.actionBarItems).toBeUndefined();
    harness().unmount();
    const done = withFactory("done", 8);
    await done.page.load();
    expect(done.page.title()?.state).toBeUndefined();
    expect(done.page.find(SpecTabs)?.tab).toBe("done");
    expect(done.page.find(SpecDeploy)).toBeDefined();
    expect(done.page.play()).toBeUndefined();
    expect(done.page.title()?.actionBarItems).toBeUndefined();
  });
});

describe("Spec page play", () => {
  const board = (tasks: { id: string; name: string; position: number }[]): AllProjectTasks =>
    ({
      boards: [
        {
          projectId,
          tasks: tasks.map((task) => ({
            ...task,
            specId: task.id === taskId ? runnable.id : second.id,
            status: "factory-queued",
            tags: [],
            revision: 1,
            createdAt: at,
            updatedAt: at,
          })),
        },
      ],
      omitted: 0,
    }) as unknown as AllProjectTasks;
  const open = async (status: SpecTask["status"], work: SpecWork) => {
    const page = setup({
      api: {
        listAll: vi.fn(async (): Promise<AllSpecs> => ({ specs: [summary(runnable)] })),
        get: vi.fn(async () => runnable),
        task: vi.fn(taskIn(status, true)),
      },
      focus: { project: projectId, specId: runnable.id },
      work,
    });
    await page.load();
    return page;
  };
  const factoryOf = (enabled: boolean, items: object[] = []) =>
    vi.fn(async () => ({
      enabled,
      revision: 1,
      settings: FACTORY_DEFAULT_SETTINGS,
      items,
    })) as never;

  it("adds a Ready spec to the Factory queue", async () => {
    const queue = vi.fn(async () => ({}));
    const page = await open("ready", { queue });
    expect(page.title()?.state).toBeUndefined();
    expect(page.play()).toMatchObject({ label: "Next: Add to Factory queue", disabled: false });
    page.play()?.run();
    await settle();
    expect(queue).toHaveBeenCalledWith({ ...identity, taskId, revision: 1 });
    expect(page.find(FactoryQueueDialog)).toBeUndefined();
  });

  it("asks which provider builds it when more than one is connected", async () => {
    const queue = vi.fn(async () => ({}));
    const providers = [
      { id: "claude", name: "Claude" },
      { id: "codex", name: "Codex" },
    ];
    const page = await open("ready", { queue, providers });
    page.play()?.run();
    page.render();
    expect(queue).not.toHaveBeenCalled();
    expect(page.find(FactoryQueueDialog)).toMatchObject({ name: runnable.title, providers });
    invoke(page.find(FactoryQueueDialog)?.onQueue, "codex");
    await settle();
    expect(queue).toHaveBeenCalledWith({ ...identity, taskId, revision: 1, provider: "codex" });
    page.render();
    expect(page.find(FactoryQueueDialog)).toBeUndefined();
    // Close puts the dialog away without queueing.
    page.play()?.run();
    page.render();
    invoke(page.find(FactoryQueueDialog)?.onClose);
    page.render();
    expect(page.find(FactoryQueueDialog)).toBeUndefined();
    expect(queue).toHaveBeenCalledTimes(1);
  });

  it("says why when the spec cannot be queued", async () => {
    const queue = vi.fn(async () => {
      throw new Error("The Factory is off.");
    });
    const page = await open("ready", { queue });
    page.play()?.run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not add the spec to the Factory queue. The Factory is off.",
    });
  });

  it("offers Pull now only for the first eligible queued spec", async () => {
    const pullNow = vi.fn(async () => ({}));
    const statuses = vi.fn(async () => board([{ id: taskId, name: runnable.title, position: 0 }]));
    const page = await open("factory-queued", { pullNow, statuses, factory: factoryOf(true) });
    expect(page.title()?.state).toBeUndefined();
    expect(page.play()).toMatchObject({ label: "Next: Pull now", disabled: false });
    page.play()?.run();
    await settle();
    expect(pullNow).toHaveBeenCalledWith(identity);
    harness().unmount();
    // Behind another spec, it waits its turn.
    const behind = await open("factory-queued", {
      pullNow,
      factory: factoryOf(true),
      statuses: vi.fn(async () =>
        board([
          { id: "00000000-0000-4000-8000-0000000000bb", name: "Desktop alerts", position: 0 },
          { id: taskId, name: runnable.title, position: 1 },
        ]),
      ),
    });
    expect(behind.play()).toBeUndefined();
    expect(behind.title()?.actionBarItems).toBeUndefined();
    harness().unmount();
    // A Factory that is off, or already building, pulls nothing.
    const off = await open("factory-queued", { pullNow, statuses, factory: factoryOf(false) });
    expect(off.play()).toBeUndefined();
    expect(off.title()?.actionBarItems).toBeUndefined();
    harness().unmount();
    const building = await open("factory-queued", {
      pullNow,
      statuses,
      factory: factoryOf(true, [{ taskId: other, specId: other, building: true }]),
    });
    expect(building.play()).toBeUndefined();
    expect(building.title()?.actionBarItems).toBeUndefined();
    expect(pullNow).toHaveBeenCalledTimes(1);
  });

  it("points to the Factory page for a step this page was not given", async () => {
    const page = await open("ready", {});
    expect(page.play()).toBeUndefined();
    expect(page.title()?.actionBarItems).toBeUndefined();
  });

  it("starts writing the next step when play on the Factory line opened the spec", async () => {
    const chat = chatPort();
    const page = setup({
      api: { get: vi.fn(async () => approvedIntent) },
      chat,
      focus: { project: projectId, specId: first.id, play: true },
    });
    await page.load();
    // The spec opens on the step being written, and the assistant is asked once.
    expect(page.find(SpecTabs)?.tab).toBe("requirements");
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send).toHaveBeenCalledWith(
      APP,
      first.id,
      renderSpecWriteStep({ specId: first.id, title: first.title, step: "requirements" }),
    );
    expect(chat.start).not.toHaveBeenCalled();
    harness().unmount();
    // With no chat yet, it starts one first and asks once it is ready.
    const fresh = chatPort("none");
    const waiting = setup({
      api: { get: vi.fn(async () => approvedIntent) },
      chat: fresh,
      focus: { project: projectId, specId: first.id, play: true },
    });
    await waiting.load();
    expect(fresh.start).toHaveBeenCalledWith(APP, first.id);
    expect(fresh.send).not.toHaveBeenCalled();
    expect(waiting.play()).toBeUndefined();
    expect(waiting.title()?.actionBarItems).toBeUndefined();
    fresh.state.status = "ready";
    await waiting.load();
    expect(fresh.send).toHaveBeenCalledTimes(1);
    harness().unmount();
    // A spec opened without play waits for the person.
    const idle = chatPort();
    const plain = setup({
      api: { get: vi.fn(async () => approvedIntent) },
      chat: idle,
      focus: { project: projectId, specId: first.id },
    });
    await plain.load();
    expect(idle.send).not.toHaveBeenCalled();
  });

  it("writes the next step with play on the page, and opens its tab", async () => {
    const chat = chatPort();
    const page = setup({ api: { get: vi.fn(async () => approvedIntent) }, chat });
    await openFromList(page);
    invoke(page.find(SpecTabs)?.onTab, "intent");
    await page.load();
    page.play()?.run();
    await page.load();
    expect(page.find(SpecTabs)?.tab).toBe("requirements");
    expect(chat.send).toHaveBeenCalledWith(
      APP,
      first.id,
      renderSpecWriteStep({ specId: first.id, title: first.title, step: "requirements" }),
    );
  });
});

describe("Spec view", () => {
  it("collects a written step's changes and sends them", () => {
    const onAskForChanges = vi.fn();
    const open = vi.fn();
    let status: "none" | "ready" | "busy" = "ready";
    const view = () =>
      withActions(
        harness().render(() =>
          SpecView({
            spec: first,
            step: "intent",
            place: placed("intent"),
            busy: false,
            openLink: async () => true,
            changes: { status, send: onAskForChanges, open, generate: () => {} },
          }),
        ),
      );
    // The step offers Edit; no step is approved on its own, and there is no form to step through.
    for (const gone of ["Next", "Back", "Generate"])
      expect(view().filter((node) => text(node) === gone)).toHaveLength(0);
    expect(view().filter((node) => text(node).startsWith("Approve"))).toHaveLength(0);
    const asks = () => view().filter((node) => text(node) === "Edit" && "onClick" in node.props);
    expect(asks()).toHaveLength(1);
    invoke(asks()[0]?.props.onClick);
    const area = view().find((node) => node.props.labelText === "Changes to intent");
    expect(area).toBeDefined();
    // While the changes are written, the heading row offers nothing else.
    expect(asks()).toHaveLength(0);
    const send = () => view().find((node) => text(node) === "Submit");
    expect(send()?.props.disabled).toBe(true);
    invoke(area?.props.onChange, { target: { value: "Name the alerts." } });
    expect(send()?.props.disabled).toBe(false);
    invoke(send()?.props.onClick);
    expect(onAskForChanges).toHaveBeenCalledWith("intent", "Name the alerts.");
    expect(view().find((node) => node.props.labelText === "Changes to intent")).toBeUndefined();
    // Cancel closes the form without sending.
    invoke(asks()[0]?.props.onClick);
    invoke(view().find((node) => text(node) === "Cancel")?.props.onClick);
    expect(view().find((node) => node.props.labelText === "Changes to intent")).toBeUndefined();
    expect(onAskForChanges).toHaveBeenCalledTimes(1);
    // A busy assistant cannot take changes yet.
    status = "busy";
    expect(asks()[0]?.props.disabled).toBe(true);
    // With no assistant yet, Edit opens one rather than the form.
    status = "none";
    invoke(asks()[0]?.props.onClick);
    expect(open).toHaveBeenCalledTimes(1);
    expect(view().find((node) => node.props.labelText === "Changes to intent")).toBeUndefined();
  });
});

describe("Spec step tabs", () => {
  const tab = (
    value: Spec,
    step: Parameters<typeof SpecView>[0]["step"],
    place: TrajectoryPlace,
    props: Partial<Parameters<typeof SpecView>[0]> = {},
  ) => {
    const view = () =>
      withActions(
        harness().render(() =>
          SpecView({ spec: value, step, place, busy: false, openLink: async () => true, ...props }),
        ),
      );
    const button = (label: string) =>
      view().find((node) => text(node) === label && "onClick" in node.props);
    const stage = () => view().find((node) => node.type === SpecStage)?.props;
    return { view, button, stage };
  };

  it("shows the step its tab names, wherever the spec is", () => {
    // Plan is ahead of a spec whose design is next: its tab opens all the same.
    const ahead = tab(first, "plan", placed("intent"));
    expect(ahead.stage()).toMatchObject({ stage: "plan" });
    expect(ahead.button("Edit")).toBeUndefined();
    harness().unmount();
    const behind = tab(first, "intent", placed("intent"));
    expect(behind.stage()).toMatchObject({ stage: "intent" });
  });

  it("offers the rest of the spec in one turn, through the spec's Work Owner", () => {
    // With no assistant, Generate full spec says why it is off; writing one step is play's.
    const alone = tab(approvedIntent, "intent", placed("intent"));
    expect(alone.button("Generate")).toBeUndefined();
    expect(alone.button("Generate full spec")?.props).toMatchObject({
      disabled: true,
      title: "Project closed",
    });
    harness().unmount();
    const generate = vi.fn();
    let status: "none" | "ready" | "busy" = "ready";
    const shown = tab(approvedIntent, "requirements", placed("intent"), {
      get changes() {
        return { status, send: () => {}, open: () => {}, generate };
      },
    });
    expect(shown.button("Generate full spec")?.props.disabled).toBe(false);
    invoke(shown.button("Generate full spec")?.props.onClick);
    expect(generate).toHaveBeenLastCalledWith("rest");
    // While the assistant works, it waits.
    status = "busy";
    expect(shown.button("Generate full spec")?.props.disabled).toBe(true);
    harness().unmount();
    // With only the plan left to write, play writes it: there is no rest to generate.
    const last = tab(
      { ...written, plan: null, steps: { ...written.steps, plan: { status: "empty" } } },
      "plan",
      placed("intent"),
      { changes: { status: "ready", send: () => {}, open: () => {}, generate } },
    );
    expect(last.button("Generate full spec")).toBeUndefined();
  });

  it("only reads the steps once the spec is approved and in the Factory", () => {
    const changes = {
      status: "ready" as const,
      send: () => {},
      open: () => {},
      generate: () => {},
    };
    const building = tab(runnable, "plan", placed("factory-building"), { changes });
    expect(building.button("Edit")).toBeUndefined();
    expect(building.button("Generate full spec")).toBeUndefined();
    harness().unmount();
    // A draft's written step can still be changed.
    const draft = tab(written, "plan", placed("intent"), { changes });
    expect(draft.button("Edit")).toBeDefined();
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

describe("Specs page with the spec's Work Owner", () => {
  it("opens only on first send and retries in the original project without opening Relay", async () => {
    const action = vi
      .fn()
      .mockRejectedValueOnce(new Error("Could not start the Work Owner."))
      .mockResolvedValue({ type: "chat-opened", projectId, id: "work-owner" });
    const ask = { setOpen: vi.fn() };
    const context = {
      api: { orchestrationChatAction: action },
      state: { snapshot: { ...twoProjects, chats: [] } },
      ask,
    } as unknown as SpecChatContext;
    const start = harness().render(() => {
      const [bar] = elements(specChat(context, true).bar(APP, first.id, { title: first.title }));
      return elements(invoke(bar?.type, bar?.props)).find((node) => node.props.startOnSend)?.props
        .startOnSend as { open(): Promise<string> };
    });
    expect(action).not.toHaveBeenCalled();
    await expect(start.open()).rejects.toThrow("Could not start the Work Owner.");
    await expect(start.open()).resolves.toBe("work-owner");
    expect(action).toHaveBeenCalledTimes(2);
    expect(action).toHaveBeenLastCalledWith({ type: "new", projectId, spec: { id: first.id } });
    expect(ask.setOpen).not.toHaveBeenCalled();
  });

  it("embeds the selected spec's Work Owner beside the spec", async () => {
    const chat = chatPort();
    const page = setup({ chat });
    await page.load();
    // The list has no spec, so no assistant.
    expect(chat.bar).not.toHaveBeenCalled();
    const tree = await openFromList(page);
    // The spec goes to the one assistant by its project folder.
    expect(chat.bar).toHaveBeenLastCalledWith(APP, first.id, { title: first.title });
    expect(tree.find((node) => node.props.className === "specs-chat")?.props.children).toContain(
      "chat bar",
    );
    expect(tree.find((node) => node.props["aria-label"] === "Specs")?.props.className).toBe(
      "specs-page specs-workspace",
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

  it("generates a step through the spec's Work Owner, starting it first when there is none", async () => {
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
    chat.send.mockRejectedValue(new Error("The Work Owner is busy."));
    chat.start.mockRejectedValue(new Error("Code60 could not start the chat."));
    const page = setup({ api: { get: vi.fn(async () => approvedIntent) }, chat });
    await openFromList(page);
    const changes = () => page.find(SpecView)?.changes as Parameters<typeof SpecView>[0]["changes"];
    invoke(changes()?.generate, "requirements");
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not send the request to the Work Owner. The Work Owner is busy.",
    });
    chat.state.status = "none";
    await page.load();
    invoke(changes()?.open);
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not start the Work Owner. Code60 could not start the chat.",
    });
  });
});

describe("the files of a capability", () => {
  function folder(paged = false) {
    const notify = vi.fn(async () => {});
    const reveal = vi.fn(async () => true);
    let disk = { text: "Saved", digest: "a".repeat(64), modified: at };
    const files = vi.fn<NonNullable<SpecsApi["files"]>>(async ({ operation }) => {
      const base = { label: "Show in Finder", entries: [] };
      switch (operation.action) {
        case "history":
          return { ...base, history: [{ at, author: "Owner", text: "Earlier" }] };
        case "list":
        case "search": {
          const sibling = operation.action === "search";
          const more = sibling && operation.page === 1;
          return {
            ...base,
            ...(sibling && !more ? { nextPage: 1, incomplete: true } : {}),
            entries: [
              {
                specId: sibling ? "sibling" : "home",
                capability: sibling ? "Billing" : "Inbox",
                path: more ? "second.md" : "notes.md",
                directory: false,
                modified: at,
              },
            ],
          };
        }
        case "read":
          if (paged)
            return {
              ...base,
              file: operation.page ? { ...disk, text: "Last page" } : { ...disk, nextPage: 1 },
            };
          return { ...base, file: disk };
        case "write": {
          if (operation.expected !== null && operation.expected !== disk.digest)
            throw new Error("Disk changed.");
          disk = { ...disk, text: operation.text, digest: "b".repeat(64) };
          return { ...base, file: disk };
        }
        default:
          return base;
      }
    });
    const props = {
      id: "home",
      title: "Inbox",
      api: { files, reveal, openWebLink: async () => true },
      project: identity,
      drafts: new Map(),
      notify,
    };
    const nodes = () => elements(harness().render(() => CapabilityFiles(props)));
    const pick = (predicate: (node: Node) => boolean) => {
      const n = nodes().find(predicate);
      if (!n) throw new Error("Missing control");
      return n.props;
    };
    const control = (name: string) =>
      pick(
        (n) =>
          (n.type === MenuItem ? n.props.label : text(n.props.children)) === name &&
          !!n.props.onClick,
      );
    const event = { preventDefault: vi.fn() };
    const click = async (name: string) => {
      invoke(control(name).onClick, event);
      await settle();
    };
    const type = (id: string, value: string) =>
      invoke(pick((n) => n.props.id === "capability-" + id).onChange, { target: { value } });
    const submit = async () => {
      const forms = nodes().filter((n) => n.type === "form");
      invoke(forms.at(-1)?.props.onSubmit, event);
      await settle();
    };
    nodes();
    return {
      notify,
      reveal,
      files,
      click,
      type,
      submit,
      nodes,
      pick,
      external: () => {
        disk = { ...disk, text: "From Finder", digest: "c".repeat(64) };
      },
    };
  }

  it.each([
    ["report.md", "report.md"],
    [" report.md", '"␠report.md"'],
    ["report.md ", '"report.md␠"'],
    ["one two", "one two"],
    ["one  two", '"one␠␠two"'],
    ["   ", '"␠␠␠"'],
    ["␠report.md", "␠report.md"],
  ])("pages literal whitespace and opens the displayed path %j", async (path, label) => {
    const f = folder();
    await settle();
    f.type("search", "   ");
    await f.submit();
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "search", query: "   " },
    });
    const more = () =>
      f.pick((n) => !!n.props.onClick && text(n.props.children) === "Show more results");
    expect(more().disabled).toBe(false);
    f.type("search", "  ");
    expect(more().disabled).toBe(true);
    f.type("search", "   ");
    f.files.mockResolvedValueOnce({
      label: "Show in Finder",
      entries: [{ specId: "sibling", capability: "Billing", path, directory: false, modified: at }],
    });
    await f.click("Show more results");
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "search", query: "   ", page: 1 },
    });
    await f.click("Billing / " + label);
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "read", specId: "sibling", path },
    });
    expect(text(f.nodes())).toContain(label);
    await f.click("Show in Finder");
    expect(f.reveal).toHaveBeenCalledWith({ ...identity, id: "sibling", path, file: true });
  });

  it("reads large files in both directions without offering a partial save", async () => {
    const f = folder(true);
    await settle();
    await f.click("notes.md");
    expect(text(f.nodes())).not.toContain("Edit");
    await f.click("Next page");
    expect(text(f.nodes())).toContain("Last page");
    expect(text(f.nodes())).not.toContain("Edit");
    await f.click("Show in Finder");
    expect(f.reveal).toHaveBeenCalledWith({
      ...identity,
      id: "home",
      path: "notes.md",
      file: true,
    });
    await f.click("Previous page");
    expect(text(f.nodes())).toContain("Saved");
    f.external();
    await f.click("Next page");
    expect(f.pick((n) => n.type === ErrorNotice).message).toContain("changed");
    expect(f.notify).not.toHaveBeenCalled();
  });

  it("keeps drafts when the file changes externally and sends only after explicit notification", async () => {
    const f = folder();
    await settle();
    await f.click("Show in Finder");
    expect(f.reveal).toHaveBeenCalledWith({ ...identity, id: "home", path: "" });
    await f.click("notes.md");
    await f.click("Edit");
    f.type("text", "My edit");
    f.external();
    await f.submit();
    await f.click("Compare with disk");
    expect(text(f.nodes())).toContain("From Finder");
    await f.click("Use my draft");
    invoke(f.pick((n) => n.props.id === "capability-text").onKeyDown, {
      metaKey: true,
      key: "s",
      preventDefault: vi.fn(),
    });
    await settle();
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: {
        action: "write",
        specId: "home",
        path: "notes.md",
        text: "My edit",
        expected: "c".repeat(64),
      },
    });
    expect(f.notify).not.toHaveBeenCalled();
    await f.click("Notify Work Owner");
    f.type("name", "Check this");
    await f.submit();
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(
      "Inbox / notes.md\nCapability home\nCheck this",
      "home",
    );
    await f.click("Version history");
    await f.click("Restore as draft");
    expect(f.pick((n) => n.props.id === "capability-text").value).toBe("Earlier");
    await f.click("Cancel");
    expect(f.notify).toHaveBeenCalledOnce();
  });
  it.each(["aaaaaaaa", "bbbbbbbb"])("opens the labeled Receipts file for %s", async (ref) => {
    const f = folder();
    await settle();
    const entries = ["aaaaaaaa", "bbbbbbbb"].map((ownerRef) => ({
      specId: ownerRef + "-0000-4000-8000-000000000001",
      capability: "Receipts",
      path: "rules.md",
      directory: false,
      modified: at,
    }));
    f.files.mockResolvedValueOnce({ label: "Show in Finder", entries });
    f.type("search", "rules.md");
    await f.submit();
    for (const id of ["aaaaaaaa", "bbbbbbbb"])
      expect(text(f.nodes())).toContain("Receipts (" + id + ") / rules.md");
    const specId = ref + "-0000-4000-8000-000000000001";
    await f.click("Receipts (" + ref + ") / rules.md");
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "read", specId, path: "rules.md" },
    });
    expect(text(f.nodes())).toContain("Receipts (" + ref + ")");
    await f.click("Show in Finder");
    expect(f.reveal).toHaveBeenCalledWith({
      ...identity,
      id: specId,
      path: "rules.md",
      file: true,
    });
  });

  it.each(["aaaaaaaa", "bbbbbbbb"])(
    "keeps literal and generated labels distinct when opening %s",
    async (ref) => {
      const f = folder();
      await settle();
      const entry = (prefix: string, capability: string, ownerRef?: string) => ({
        specId: prefix + "-0000-4000-8000-000000000001",
        capability,
        ownerRef,
        path: "overview.md",
        directory: false,
        modified: at,
        excerpt: "sharedword",
      });
      const a = entry("aaaaaaaa", "Invoices", "aaaaaaaa");
      const b = entry("bbbbbbbb", "Invoices (aaaaaaaa)");
      f.files
        .mockResolvedValueOnce({ label: "Show in Finder", entries: [a], nextPage: 1 })
        .mockResolvedValueOnce({ label: "Show in Finder", entries: [b] });
      f.type("search", "sharedword");
      await f.submit();
      await f.click("Show more results");
      const first = "Invoices (aaaaaaaa)";
      const second = "Invoices (aaaaaaaa) (bbbbbbbb)";
      for (const owner of [first, second])
        expect(text(f.nodes())).toContain(owner + " / overview.md");
      const owner = ref === "aaaaaaaa" ? first : second;
      await f.click(owner + " / overview.md");
      expect(f.files).toHaveBeenLastCalledWith({
        ...identity,
        operation: {
          action: "read",
          specId: ref === "aaaaaaaa" ? a.specId : b.specId,
          path: "overview.md",
        },
      });
      expect(text(f.pick((n) => n.props["aria-label"] === "File location").children)).toBe(
        "Files" + owner + "/ overview.md",
      );
    },
  );

  it("keeps the project owner reference visible across search pages and when the query changes", async () => {
    const f = folder();
    await settle();
    const receipt = (ownerRef: string) => ({
      specId: ownerRef + "-0000-4000-8000-000000000001",
      ownerRef,
      capability: "Receipts",
      path: "rules.md",
      directory: false,
      modified: at,
    });
    f.files
      .mockResolvedValueOnce({
        label: "Show in Finder",
        entries: [receipt("11111111")],
        nextPage: 1,
      })
      .mockResolvedValueOnce({ label: "Show in Finder", entries: [receipt("22222222")] });
    f.type("search", "rules.md");
    await f.submit();
    expect(text(f.nodes())).toContain("Receipts (11111111) / rules.md");
    await f.click("Show more results");
    f.type("search", "another");
    expect(text(f.nodes())).toContain("Receipts (11111111) / rules.md");
    await f.click("Receipts (22222222) / rules.md");
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "read", specId: receipt("22222222").specId, path: "rules.md" },
    });
  });

  it("shows full IDs if two owners have the same short prefix", async () => {
    const f = folder();
    await settle();
    const ids = ["11111111-0000-4000-8000-000000000001", "11111111-0000-4000-8000-000000000002"];
    f.files.mockResolvedValueOnce({
      label: "Show in Finder",
      entries: ids.map((specId) => ({
        specId,
        ownerRef: "11111111",
        capability: "Receipts",
        path: "intent.md",
        directory: false,
        modified: at,
      })),
    });
    f.type("search", "intent.md");
    await f.submit();
    for (const id of ids) expect(text(f.nodes())).toContain("Receipts (" + id + ") / intent.md");
  });

  it("opens a later search match while keeping the original results", async () => {
    const f = folder();
    await settle();
    f.type("search", "fees");
    await f.submit();
    await f.click("Show more results");
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "search", query: "fees", page: 1 },
    });
    expect(text(f.nodes())).toContain("Billing / notes.md");
    expect(text(f.nodes())).not.toContain("Show more results");
    await f.click("Billing / second.md");
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "read", specId: "sibling", path: "second.md" },
    });
  });
  it("searches across the project and edits files in the matching capability", async () => {
    const f = folder();
    await settle();
    f.type("search", "fees");
    await f.submit();
    await f.click("Billing / notes.md");
    expect(f.files).toHaveBeenLastCalledWith({
      ...identity,
      operation: { action: "read", specId: "sibling", path: "notes.md" },
    });
    await f.click("Show in Finder");
    expect(f.reveal).toHaveBeenCalledExactlyOnceWith({
      ...identity,
      id: "sibling",
      path: "notes.md",
      file: true,
    });
    expect(f.notify).not.toHaveBeenCalled();
    await f.click("Notify Work Owner");
    await f.submit();
    expect(f.notify).toHaveBeenCalledExactlyOnceWith(
      "Billing / notes.md\nCapability sibling",
      "sibling",
    );
    await f.click("Rename");
    f.type("name", "fees.md");
    await f.submit();
    expect(f.files).toHaveBeenCalledWith({
      ...identity,
      operation: {
        action: "move",
        specId: "sibling",
        path: "notes.md",
        destination: "sibling",
        to: "fees.md",
        expected: "a".repeat(64),
      },
    });
    await f.click("Files");
    await f.click("New folder");
    f.type("name", "Research");
    await f.submit();
    expect(f.files).toHaveBeenCalledWith({
      ...identity,
      operation: { action: "folder", specId: "home", path: "Research" },
    });
    await f.click("New file");
    f.type("name", "notes.txt");
    await f.submit();
    expect(f.files).toHaveBeenCalledWith({
      ...identity,
      operation: { action: "write", specId: "home", path: "notes.txt", text: "", expected: null },
    });
  });
});
