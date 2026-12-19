import { Tabs } from "@carbon/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AllFactories,
  type AllProjectTasks,
  FACTORY_CHECK_MS,
  FACTORY_DEFAULT_SETTINGS,
  FACTORY_LINE_DEFAULTS,
  type Factory,
  type FactoryLineGate,
  type FactoryLine as FactoryLineRead,
  type FactorySettings,
  type ProjectTask,
  type WorkflowRead,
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
  const hooks = runtime.current.hooks;
  return {
    ...actual,
    ...hooks,
    // The line keeps its re-render counter in a reducer.
    useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S) {
      const [state, set] = hooks.useState(initial);
      return [state, (action: A) => set((current: S) => reducer(current, action))] as const;
    },
  };
});

import { AnchoredMenu } from "../src/renderer/anchored-menu.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { WorkflowStagesBar } from "../src/renderer/mission-control-workflows.js";
import { Modal } from "../src/renderer/modal.js";
import { PageTitle } from "../src/renderer/page-title.js";
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import {
  FactoryDetail,
  FactoryFlow,
  FactoryNextPullTimer,
  FactoryStageCard,
  type FactoryTasksRead,
} from "../src/renderer/plugins/factory/factory-detail.js";
import {
  FactoryFields,
  PermissionWarning,
} from "../src/renderer/plugins/factory/factory-fields.js";
import {
  factoryLine,
  type LineGroup,
  type LineRow,
  lineTitle,
  withProviders,
} from "../src/renderer/plugins/factory/factory-line.js";
import { linePlace } from "../src/renderer/plugins/factory/factory-line-flow.js";
import {
  linePulls,
  pullable,
  pullBlocked,
  queuedTimer,
} from "../src/renderer/plugins/factory/factory-line-pull.js";
import { PullNow, QueuedTimer } from "../src/renderer/plugins/factory/factory-line-pull-view.js";
import {
  FactoryLine,
  FactoryLineFlow,
  FactoryLineStage,
} from "../src/renderer/plugins/factory/factory-line-view.js";
import { FactoryLineWork } from "../src/renderer/plugins/factory/factory-line-work.js";
import {
  countdown,
  type FactoryStage,
  factoryNextPull,
  factoryStages,
  nextPullText,
  settingsDraft,
} from "../src/renderer/plugins/factory/factory-model.js";
import { FactoryPage } from "../src/renderer/plugins/factory/factory-page.js";
import {
  type FactoryRead,
  FactorySettingsForm,
} from "../src/renderer/plugins/factory/factory-settings.js";
import { FactoryStageSpecs } from "../src/renderer/plugins/factory/factory-stage-specs.js";
import { FactoryWizard, WIZARD_STEPS } from "../src/renderer/plugins/factory/factory-wizard.js";
import {
  ProjectFactory,
  ProjectFactoryWizard,
  projectFactoryView,
} from "../src/renderer/plugins/factory/project-factory.js";
import { ProjectTaskDialog } from "../src/renderer/plugins/tasks/project-task-dialog.js";
import type { TaskAction } from "../src/renderer/plugins/tasks/project-tasks-model.js";
import type { ProjectTasksApi } from "../src/renderer/plugins/tasks/project-tasks-session.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { elements } from "./support/hook-harness.js";

/** Opens no web link: these tests do not follow a pull request to GitHub. */
const noLink = async () => true;

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Node = ReturnType<typeof elements>[number];
const settle = async () => {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
};
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";

afterEach(() => {
  harness().unmount();
});

/** Calls a handler prop, failing the test when it is missing. */
const call = (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== "function") throw new Error("No handler");
  return handler(...args);
};
const click = (node: Node | undefined) => {
  if (typeof node?.props.onClick !== "function") throw new Error("No button");
  node.props.onClick();
};
const button = (tree: Node[], label: string) =>
  tree.find(
    (node) => text(node) === label && ("onClick" in node.props || node.props.type === "submit"),
  );
/** A dialog's footer buttons: the footer is a prop, so the tree does not hold it. */
const footer = (tree: Node[]) => elements(tree.find((node) => node.type === Modal)?.props.footer);

const stageName = (node: Node) => (node.props.group as { name: string }).name;
const projectId = "01900000-0000-4000-8000-000000000010";
const secondId = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const settings = FACTORY_DEFAULT_SETTINGS;
const off: Factory = { enabled: false, revision: 0, settings, items: [] };
const on: Factory = { enabled: true, revision: 1, settings, items: [] };
const identity = { projectId, databaseEpoch: 3 };
const project = { id: projectId, path: "/code/app", active: true, loaded: true };

function fakeApi(result: Partial<FactoryApi> = {}) {
  return {
    get: vi.fn(async () => on),
    listAll: vi.fn(async (): Promise<AllFactories> => ({ factories: [] })),
    setEnabled: vi.fn(async () => on),
    saveSettings: vi.fn(async () => on),
    queue: vi.fn(),
    pullNow: vi.fn(async () => on),
    tasks: vi.fn(async (): Promise<{ tasks: ProjectTask[] }> => ({ tasks: [] })),
    allTasks: vi.fn(async (): Promise<AllProjectTasks> => ({ boards: [], omitted: 0 })),
    readWorkflow: vi.fn(async (): Promise<WorkflowRead | null> => null),
    tokens: vi.fn(async () => ({ specs: [] })),
    line: vi.fn(
      async (): Promise<FactoryLineRead> => ({
        settings: FACTORY_LINE_DEFAULTS,
        revision: 0,
        counts: {},
        pulledAt: {},
        asked: [],
      }),
    ),
    saveLine: vi.fn(),
    advance: vi.fn(),
    ...result,
  };
}

/** The Factory page, with two loaded projects unless `open` is false. */
function setup(result: Partial<FactoryApi> = {}, open = true) {
  const api = fakeApi(result);
  // Each test project uses one ID for the database and the window, to keep fixtures short.
  const loaded = open
    ? [
        { id: projectId, path: "/code/app", active: true, loaded: true },
        { id: secondId, path: "/code/other", active: false, loaded: false },
      ].map(({ id, path, active }) => ({
        id,
        instanceId: id,
        path,
        openedAt: "2026-12-01T00:00:00.000Z",
        loaded: { active, chatIds: [], workerIds: [] },
      }))
    : [];
  const snapshot = {
    databaseEpoch: 3,
    knownProjects: loaded,
    pluginRevisions: { factory: 1 },
  } as unknown as ShownSnapshot;
  const onOpenProject = vi.fn();
  const tasks = {} as ProjectTasksApi;
  const specs = { open: vi.fn() };
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        FactoryPage({
          openLink: noLink,
          api: api as FactoryApi,
          tasks,
          specs,
          snapshot,
          onOpenProject,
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
  /** Raises the Factory's revision, as the host does on every change, and lets the page read. */
  const raise = async () => {
    const revisions = snapshot.pluginRevisions as { factory: number };
    revisions.factory += 1;
    render();
    await settle();
    return render();
  };
  return {
    api,
    tasks,
    specs,
    onOpenProject,
    raise,
    render,
    load,
  };
}

describe("Factory page", () => {
  it("asks for a project when none is open", () => {
    const page = setup({}, false);
    click(button(page.render(), "Open Project"));
    expect(page.onOpenProject).toHaveBeenCalledOnce();
  });

  it("has no tabs, cards or New Factory, and reads no Factory", async () => {
    const page = setup();
    const tree = await page.load();
    // The line is the whole page: no Templates or Schedules tab.
    expect(tree.some((node) => node.type === Tabs)).toBe(false);
    expect(button(tree, "New Factory")).toBeUndefined();
    expect(page.api.listAll).not.toHaveBeenCalled();
    expect(page.api.get).not.toHaveBeenCalled();
    // The page has no Help section.
    expect(tree.some((node) => node.type === "h2" && text(node) === "Help")).toBe(false);
  });
});

/** One project's Factory page, as its Factory button on the Projects page opens it. */
function detailSetup(result: Partial<FactoryApi> = {}, open = true) {
  const api = fakeApi(result);
  const onOpenSpec = vi.fn();
  const onOpenWorkflow = vi.fn();
  let revision = "1:0";
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        ProjectFactory({
          api: api as FactoryApi,
          identity,
          open,
          revision,
          onOpenSpec,
          onOpenWorkflow,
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
  const detail = () =>
    tree.find((node) => node.type === FactoryDetail)?.props as
      | {
          factory: FactoryRead;
          tasks: FactoryTasksRead;
          busy: boolean;
          error: string | undefined;
          onSave(settings: FactorySettings, enabled: boolean): void;
          onOpenSpec?(specId: string): void;
          onOpenWorkflow?(workflowId: string): void;
          opening?: boolean;
          workflowError?: string;
          open: boolean;
        }
      | undefined;
  /** Raises the revision, as a Factory or spec change does, and lets the page read. */
  const raise = async () => {
    revision = `${Number(revision.split(":")[0]) + 1}:0`;
    return load();
  };
  /** Closes the page, as leaving the Projects page does, and opens it again. */
  const reopen = async () => {
    harness().unmount();
    return load();
  };
  return { api, onOpenSpec, onOpenWorkflow, render, load, detail, raise, reopen };
}

describe("a project's Factory", () => {
  it("reads the Factory and its tasks, and opens a spec", async () => {
    const board = { tasks: [] };
    const get = vi.fn(async (): Promise<Factory> => on);
    const page = detailSetup({ get, tasks: vi.fn(async () => board) });
    page.render();
    expect(page.detail()).toMatchObject({
      factory: { state: "loading" },
      tasks: { state: "loading" },
    });
    await page.load();
    expect(page.api.get).toHaveBeenCalledWith(identity);
    expect(page.api.tasks).toHaveBeenCalledWith(identity);
    expect(page.detail()).toMatchObject({
      // The project is open, so the Factory can pull from its queue.
      open: true,
      factory: { state: "ready", factory: on },
      tasks: { state: "ready", tasks: [] },
    });
    page.detail()?.onOpenSpec?.("spec-1");
    expect(page.onOpenSpec).toHaveBeenCalledWith("spec-1");
    // A change reads it again, keeping what it shows meanwhile.
    get.mockResolvedValue({ ...on, revision: 5 });
    page.render();
    await page.raise();
    expect(page.api.get).toHaveBeenCalledTimes(2);
    expect(page.detail()?.factory).toEqual({ state: "ready", factory: { ...on, revision: 5 } });
  });

  it("saves the settings at the revision it read, and sends nothing else when the switch stays", async () => {
    const saved: Factory = { ...on, revision: 2 };
    const page = detailSetup({ saveSettings: vi.fn(async () => saved) });
    await page.load();
    page.detail()?.onSave({ ...settings, everyMinutes: 30 }, true);
    page.render();
    expect(page.detail()?.busy).toBe(true);
    await settle();
    page.render();
    expect(page.api.saveSettings).toHaveBeenCalledWith({
      ...identity,
      settings: { ...settings, everyMinutes: 30 },
      revision: 1,
    });
    expect(page.api.setEnabled).not.toHaveBeenCalled();
    expect(page.detail()).toMatchObject({
      factory: { state: "ready", factory: saved },
      busy: false,
      error: undefined,
    });
  });

  it("reads a Factory again after one check while it has not checked its queues", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const checked = { ...on, checkedAt: "2026-12-13T10:00:00.000Z" };
      const get = vi.fn(async (): Promise<Factory> => on);
      const page = detailSetup({ get });
      await page.load();
      expect(page.detail()?.factory).toEqual({ state: "ready", factory: on });
      const reads = get.mock.calls.length;
      get.mockResolvedValue(checked);
      const wait = async () => {
        vi.advanceTimersByTime(FACTORY_CHECK_MS);
        page.render();
        await settle();
        page.render();
      };
      await wait();
      expect(get).toHaveBeenCalledTimes(reads + 1);
      expect(page.detail()?.factory).toEqual({ state: "ready", factory: checked });
      // Once it has checked, the countdown runs on its own.
      await wait();
      expect(get).toHaveBeenCalledTimes(reads + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why a Factory's tasks could not be read", async () => {
    const page = detailSetup({
      tasks: vi.fn(async () => Promise.reject(new Error("Tasks is off."))),
    });
    await page.load();
    expect(page.detail()?.tasks).toEqual({
      state: "failed",
      error: "Could not read the project's tasks. Tasks is off.",
    });
  });

  it("turns a Factory off after saving its settings, and keeps what it saved if that fails", async () => {
    const saved: Factory = { ...on, revision: 2 };
    const page = detailSetup({
      saveSettings: vi.fn(async () => saved),
      setEnabled: vi.fn(async () => Promise.reject(new Error("A build is running."))),
    });
    await page.load();
    page.detail()?.onSave(settings, false);
    await settle();
    page.render();
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      ...identity,
      enabled: false,
      revision: 2,
    });
    expect(page.detail()).toMatchObject({
      error: "Could not turn the Factory off. A build is running.",
      factory: { state: "ready", factory: saved },
      busy: false,
    });
    // Opening it again starts clear.
    await page.reopen();
    expect(page.detail()).toMatchObject({ error: undefined });
  });

  it("turns a Factory on after saving, and shows it on", async () => {
    const page = detailSetup({
      get: vi.fn(async () => off),
      saveSettings: vi.fn(async () => off),
    });
    await page.load();
    page.detail()?.onSave(settings, true);
    await settle();
    page.render();
    expect(page.api.setEnabled).toHaveBeenCalledWith({ ...identity, enabled: true, revision: 0 });
    expect(page.detail()).toMatchObject({
      factory: { state: "ready", factory: on },
      error: undefined,
    });
  });

  it("says why a Factory could not be read or saved", async () => {
    const unread = detailSetup({
      get: vi.fn(async () => Promise.reject(new Error("No database."))),
    });
    await unread.load();
    expect(unread.detail()?.factory).toEqual({
      state: "failed",
      error: "Could not read the Factory. No database.",
    });
    // Saving needs a Factory that the page read.
    unread.detail()?.onSave(settings, true);
    expect(unread.api.saveSettings).not.toHaveBeenCalled();
    harness().unmount();

    const unsaved = detailSetup({
      saveSettings: vi.fn(async () => Promise.reject(new Error("The Factory changed."))),
    });
    await unsaved.load();
    unsaved.detail()?.onSave(settings, true);
    await settle();
    unsaved.render();
    expect(unsaved.detail()?.error).toBe("Could not save the settings. The Factory changed.");
  });
});

describe("New Factory from a project", () => {
  const wizardSetup = (result: Partial<FactoryApi> = {}) => {
    const api = fakeApi(result);
    const onCreated = vi.fn();
    const onClose = vi.fn();
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectFactoryWizard({ api: api as FactoryApi, identity, project, onCreated, onClose }),
        ),
      );
      return tree;
    };
    const wizard = () =>
      tree.find((node) => node.type === FactoryWizard)?.props as {
        project: { id: string };
        busy: boolean;
        error: string | undefined;
        onCreate(settings: FactorySettings): void;
        onClose(): void;
      };
    return { api, onCreated, onClose, render, wizard };
  };

  it("knows whether the project has a Factory", async () => {
    const api = fakeApi({
      listAll: vi.fn(async () => ({ factories: [{ projectId: secondId, enabled: false }] })),
    });
    expect(await projectFactoryView(api, identity)).toBe("new");
    expect(await projectFactoryView(api, { ...identity, projectId: secondId })).toBe("detail");
    expect(api.listAll).toHaveBeenCalledWith({ databaseEpoch: 3 });
  });

  it("creates the project's Factory: settings first, then on", async () => {
    const saved: Factory = { ...off, revision: 4 };
    const page = wizardSetup({
      get: vi.fn(async () => off),
      saveSettings: vi.fn(async () => saved),
    });
    page.render();
    expect(page.wizard().project).toBe(project);
    page.wizard().onCreate({ ...settings, autoApprove: true });
    page.render();
    expect(page.wizard().busy).toBe(true);
    // Closing waits for the create to finish.
    page.wizard().onClose();
    expect(page.onClose).not.toHaveBeenCalled();
    await settle();
    page.render();
    expect(page.api.get).toHaveBeenCalledWith(identity);
    expect(page.api.saveSettings).toHaveBeenCalledWith({
      ...identity,
      settings: { ...settings, autoApprove: true },
      revision: 0,
    });
    expect(page.api.setEnabled).toHaveBeenCalledWith({ ...identity, enabled: true, revision: 4 });
    expect(page.onCreated).toHaveBeenCalledOnce();
    expect(page.wizard().busy).toBe(false);
  });

  it("says why it could not create the Factory, and closes on request", async () => {
    const page = wizardSetup({
      setEnabled: vi.fn(async () => Promise.reject(new Error("Delete 2 columns first."))),
    });
    page.render();
    page.wizard().onCreate(settings);
    await settle();
    page.render();
    expect(page.wizard().error).toBe("Could not create the Factory. Delete 2 columns first.");
    expect(page.onCreated).not.toHaveBeenCalled();
    page.wizard().onClose();
    expect(page.onClose).toHaveBeenCalledOnce();
  });
});

/** Every stage of the line, in line order. */
const STAGES = [
  "Intent",
  "Requirements",
  "Design",
  "Plan",
  "Ready",
  "Queued",
  "Building",
  "In review",
  "Deploying",
  "Done",
];

describe("Factory line", () => {
  const spec = (name: string, status: ProjectTask["status"], updatedAt: string) =>
    ({
      id: `${name}-task`,
      specId: `${name}-spec`,
      name,
      status,
      tags: [],
      position: 0,
      revision: 1,
      createdAt: updatedAt,
      updatedAt,
    }) as ProjectTask;
  const boards: AllProjectTasks = {
    boards: [
      {
        projectId,
        tasks: [
          spec("Inbox", "factory-building", "2026-12-02T00:00:00.000Z"),
          spec("Search", "spec", "2026-12-01T00:00:00.000Z"),
        ],
      },
      {
        projectId: secondId,
        tasks: [spec("Login", "factory-building", "2026-12-03T00:00:00.000Z")],
      },
      { projectId: "gone", tasks: [spec("Lost", "done", "2026-12-03T00:00:00.000Z")] },
    ],
    omitted: 0,
  };
  const projects = [
    { id: projectId, path: "/code/app", active: true, loaded: true },
    { id: secondId, path: "/code/other", active: false, loaded: false },
  ];

  it("lists every stage in line order, each with its specs from every project, newest first", () => {
    const groups = factoryLine(boards, projects);
    expect(groups.map((group) => group.name)).toEqual(STAGES);
    const building = groups.find((group) => group.name === "Building");
    // A draft whose steps are not read yet waits on Intent.
    expect(groups.find((group) => group.name === "Intent")?.rows).toHaveLength(1);
    // A stage with no specs is still listed.
    expect(groups.find((group) => group.name === "Done")?.rows).toEqual([]);
    expect(building?.rows.map((row) => [row.title, row.project, row.task.id])).toEqual([
      ["Login", "other", "Login-task"],
      ["Inbox", "app", "Inbox-task"],
    ]);
  });

  it("places a draft by its steps and a spec that needs attention where it stopped", () => {
    const step = (status: "empty" | "draft" | "approved") => ({ status });
    const steps = {
      intent: step("draft"),
      requirements: step("draft"),
      design: step("empty"),
      plan: step("empty"),
    };
    const line: AllProjectTasks = {
      boards: [
        {
          projectId,
          tasks: [
            spec("Search", "spec", "2026-12-01T00:00:00.000Z"),
            spec("Stuck", "factory-attention", "2026-12-01T00:00:00.000Z"),
            spec("Inbox", "factory-review", "2026-12-02T00:00:00.000Z"),
            { ...spec("First", "factory-queued", "2026-12-01T00:00:00.000Z"), position: 0 },
            { ...spec("Second", "factory-queued", "2026-12-02T00:00:00.000Z"), position: 1 },
            spec("Manual", "running", "2026-12-01T00:00:00.000Z"),
          ],
        },
      ],
      omitted: 0,
    };
    const summary = { id: "Search-spec", projectId, steps, revision: 4 } as never;
    const factory = {
      ...on,
      items: [{ taskId: "Stuck-task", specId: "Stuck-spec", stoppedAt: "review" }],
    } as Factory;
    const groups = factoryLine(line, projects, {
      specs: new Map([["Search-spec", summary]]),
      factories: new Map([[projectId, factory]]),
    });
    const rows = (stage: string) => groups.find((group) => group.stage === stage)?.rows ?? [];
    // Intent and Requirements are written, so the draft is on Design and play writes it.
    expect(rows("design").map((row) => [row.title, row.advance])).toEqual([
      ["Search", { action: { kind: "write", step: "design" }, label: "Write design" }],
    ]);
    expect(rows("design")[0]?.spec).toBe(summary);
    // The stalled spec stays on In review, first, marked, and play continues it.
    expect(rows("factory-review").map((row) => [row.title, row.stalled, row.advance])).toEqual([
      ["Stuck", true, { action: { kind: "continue" }, label: "Continue" }],
      ["Inbox", undefined, { label: "The Factory is reviewing it" }],
    ]);
    // Only the first queued spec of the project can be pulled; a review in progress blocks both.
    expect(rows("factory-queued").map((row) => [row.title, row.advance?.label])).toEqual([
      ["First", "Pull now"],
      ["Second", "Waits behind First"],
    ]);
    const busy = factoryLine(line, projects, {
      factories: new Map([
        [projectId, { ...factory, items: [{ ...factory.items[0], stage: "review" }] } as Factory],
      ]),
    });
    expect(
      busy.find((group) => group.stage === "factory-queued")?.rows.map((row) => row.advance?.label),
    ).toEqual(["The Factory is building another spec", "The Factory is building another spec"]);
    // A spec whose pull request the Factory opened carries it, with its state, to its card.
    const pulled = factoryLine(line, projects, {
      factories: new Map([
        [
          projectId,
          {
            ...on,
            items: [
              {
                taskId: "Inbox-task",
                specId: "Inbox-spec",
                pull: 7,
                repository: "acme/app",
                pullState: "closed",
              },
            ],
          } as Factory,
        ],
      ]),
    });
    const pulls = pulled.flatMap((group) => group.rows).map((row) => [row.title, row.pull]);
    expect(pulls.find(([title]) => title === "Inbox")).toEqual([
      "Inbox",
      { number: 7, url: "https://github.com/acme/app/pull/7", state: "closed" },
    ]);
    expect(pulls.filter(([, pull]) => pull !== undefined)).toHaveLength(1);
    // A run by hand sits on Building and names no provider.
    expect(rows("factory-building").map((row) => [row.title, row.byHand])).toEqual([
      ["Manual", true],
    ]);
    expect(
      withProviders(groups, new Map([[projectId, { ...factory, defaultProvider: "claude" }]]))
        .find((group) => group.stage === "factory-building")
        ?.rows.map((row) => row.provider),
    ).toEqual([undefined]);
  });

  it("marks a spec a system gate asked its Work Owner about while it stays at that revision", () => {
    const steps = {
      intent: { status: "draft" as const },
      requirements: { status: "empty" as const },
      design: { status: "empty" as const },
      plan: { status: "empty" as const },
    };
    const line: AllProjectTasks = {
      boards: [
        {
          projectId,
          tasks: [
            spec("Search", "spec", "2026-12-01T00:00:00.000Z"),
            spec("Inbox", "spec", "2026-12-02T00:00:00.000Z"),
          ],
        },
      ],
      omitted: 0,
    };
    const summary = (id: string, revision: number) =>
      [id, { id, projectId, steps, revision }] as [string, never];
    const asked = (specId: string, revision: number) => ({
      specId,
      revision,
      step: "requirements" as const,
      stage: "design" as const,
      at: "2026-12-17T00:00:00.000Z",
    });
    const read = (asks?: ReturnType<typeof asked>[]) =>
      factoryLine(line, projects, {
        specs: new Map([summary("Search-spec", 3), summary("Inbox-spec", 5)]),
        asked: asks,
      }).flatMap((group) => group.rows);
    // Search is still at the revision the gate asked at; Inbox changed since, so it is not held.
    const rows = read([asked("Search-spec", 3), asked("Inbox-spec", 4)]);
    expect(rows.map((row) => [row.title, row.asked?.revision])).toEqual([
      ["Inbox", undefined],
      ["Search", 3],
    ]);
    expect(read().every((row) => row.asked === undefined)).toBe(true);
    const held = rows.find((row) => row.title === "Search") as LineRow;
    // The card says so under its title; hovering says why and what play does.
    const card = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { stage: "requirements", name: "Requirements", rows: [held] },
          openLink: noLink,
          onOpenSpec: vi.fn(),
        }),
      ),
    );
    const note = card.find((node) => text(node) === "Waits for a change");
    expect(note?.props.title).toBe(
      "The Design gate asked the spec's Work Owner to write the requirements, and the spec has not changed since. The gate asks again once the spec changes. Press play to ask the Work Owner now.",
    );
    expect(note?.props.title).not.toContain("Relay");
    harness().unmount();
  });

  it("puts play at the upper right of each spec card, off with the reason when it cannot advance", () => {
    const onPlay = vi.fn();
    const base = factoryLine(boards, projects)
      .flatMap((group) => group.rows)
      .find((row) => row.title === "Inbox") as LineRow;
    const stageOf = (row: LineRow, playDisabled = false) =>
      elements(
        harness().render(() =>
          FactoryLineStage({
            group: { stage: "factory-building", name: "Building", rows: [row] },
            openLink: noLink,
            onOpenSpec: vi.fn(),
            onActions: vi.fn(),
            onPlay,
            playDisabled,
          }),
        ),
      );
    // The card's play: the pie of the spec's conditions, which becomes play once all are met.
    // When it is on and what it says is drawn by FactoryLinePlay, tested on its own.
    const play = (tree: Node[]) =>
      tree.find((node) => "row" in node.props && "context" in node.props && "onPlay" in node.props);
    const building = stageOf(base);
    expect(play(building)?.props).toMatchObject({ row: base, disabled: false });
    // Play is the last control of the card's head: its upper right corner.
    const head = building.find((node) => node.props.className === "factory-line-spec-head");
    const controls = ((head?.props.children ?? []) as (Node | false)[]).filter(Boolean) as Node[];
    expect(controls.at(-1)).toBe(play(building));
    harness().unmount();
    // Stalled: marked under its title, and play continues it.
    const stalledRow = {
      ...base,
      stalled: true,
      advance: { action: { kind: "continue" as const }, label: "Continue" },
    };
    const stalled = stageOf(stalledRow);
    expect(text(stalled.find((node) => node.props.className === "factory-line-stalled"))).toBe(
      "Needs attention",
    );
    expect(
      stalled.find((node) => node.props.className === "factory-line-spec")?.props["data-waiting"],
    ).toBe("");
    expect(play(stalled)?.props).toMatchObject({ disabled: false, row: stalledRow });
    call(play(stalled)?.props.onPlay, stalledRow);
    expect(onPlay).toHaveBeenCalledExactlyOnceWith(stalledRow);
    harness().unmount();
    // While an earlier play is at work, every play waits.
    expect(play(stageOf(stalledRow, true))?.props.disabled).toBe(true);
    harness().unmount();
    // A run by hand says so, and a line without play offers none.
    const manual = stageOf({ ...base, byHand: true });
    expect(manual.some((node) => text(node) === "Run by hand")).toBe(true);
    harness().unmount();
    const plain = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { stage: "factory-building", name: "Building", rows: [base] },
          openLink: noLink,
          onOpenSpec: vi.fn(),
        }),
      ),
    );
    expect(play(plain)).toBeUndefined();
  });

  it("reads every spec's steps for the line and waits for them before drawing it", async () => {
    const steps = {
      intent: { status: "draft" },
      requirements: { status: "empty" },
      design: { status: "empty" },
      plan: { status: "empty" },
    };
    const page = setup({ allTasks: vi.fn(async () => boards) });
    let answer: (value: unknown) => void = () => undefined;
    const summaries = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    Object.assign(page.specs, { summaries });
    await page.load();
    const read = () =>
      page.render().find((node) => node.type === FactoryLineWork)?.props.read as {
        state: string;
        groups?: LineGroup[];
      };
    expect(summaries).toHaveBeenCalledWith({ databaseEpoch: 3 });
    expect(read().state).toBe("loading");
    answer({ specs: [{ id: "Search-spec", projectId, steps, revision: 1 }] });
    await settle();
    expect(
      read()
        .groups?.find((group) => group.stage === "requirements")
        ?.rows.map((row) => row.title),
    ).toEqual(["Search"]);
    // Play on a queued spec pulls through the page.
    const onPull = page.render().find((node) => node.type === FactoryLineWork)?.props.onPull as (
      id: string,
    ) => Promise<void>;
    await onPull(projectId);
    expect(page.api.pullNow).toHaveBeenCalledWith({ databaseEpoch: 3, projectId });
  });

  it("draws the line with drafts on Intent when the specs cannot be read", async () => {
    const page = setup({ allTasks: vi.fn(async () => boards) });
    Object.assign(page.specs, { summaries: vi.fn(async () => Promise.reject(new Error("No."))) });
    await page.load();
    await settle();
    const read = page.render().find((node) => node.type === FactoryLineWork)?.props.read as {
      groups: LineGroup[];
    };
    expect(read.groups.find((group) => group.stage === "intent")?.rows).toHaveLength(1);
  });

  it("cuts a card's title at 25 characters", () => {
    expect(lineTitle("Login")).toBe("Login");
    expect(lineTitle("a".repeat(25))).toBe("a".repeat(25));
    expect(lineTitle("a".repeat(26))).toBe(`${"a".repeat(25)}…`);
    // No space before the ellipsis, and an emoji counts as one character, never split.
    expect(lineTitle(`${"a".repeat(24)} tail`)).toBe(`${"a".repeat(24)}…`);
    expect(lineTitle(`${"🙂".repeat(26)}`)).toBe(`${"🙂".repeat(25)}…`);
  });

  it("opens on the line, which the page reads", async () => {
    const page = setup({ allTasks: vi.fn(async () => boards) });
    const tree = await page.load();
    expect(page.api.allTasks).toHaveBeenCalledWith({ databaseEpoch: 3 });
    const work = () =>
      page.render().find((node) => node.type === FactoryLineWork)?.props as {
        api: unknown;
        openLink: unknown;
        specs: unknown;
        projects: { id: string }[];
        databaseEpoch: number;
        all: AllProjectTasks;
        read: { state: string; groups?: { name: string }[] };
      };
    expect(tree.some((node) => node.type === FactoryLineWork)).toBe(true);
    expect(work()).toMatchObject({
      api: page.tasks,
      specs: page.specs,
      databaseEpoch: 3,
      all: boards,
    });
    // A card's pull request opens through the page's web-link opener.
    expect(work().openLink).toBe(noLink);
    expect(work().projects.map((entry) => entry.id)).toEqual([projectId, secondId]);
    expect(work().read.groups?.map((group) => group.name)).toEqual(STAGES);
    // Any change reads the line again.
    await page.raise();
    expect(page.api.allTasks).toHaveBeenCalledTimes(2);
  });

  it("reads the Factory of each project with queued specs for Queued's timer and Building's Pull now", async () => {
    const queued: AllProjectTasks = {
      boards: [
        { projectId, tasks: [spec("Queued", "factory-queued", "2026-12-02T00:00:00.000Z")] },
      ],
      omitted: 0,
    };
    const page = setup({ allTasks: vi.fn(async () => queued) });
    await page.load();
    await settle();
    expect(page.api.get).toHaveBeenCalledWith({ databaseEpoch: 3, projectId });
    const asides = page.render().find((node) => node.type === FactoryLineWork)?.props
      .asides as Record<
      string,
      {
        type: unknown;
        props: { pulls: { projectId: string }[]; onPull?: (id: string) => Promise<void> };
      }
    >;
    expect(asides["factory-queued"]?.type).toBe(QueuedTimer);
    expect(asides["factory-building"]?.type).toBe(PullNow);
    expect(asides["factory-building"]?.props.pulls.map((pull) => pull.projectId)).toEqual([
      projectId,
    ]);
    await asides["factory-building"]?.props.onPull?.(projectId);
    expect(page.api.pullNow).toHaveBeenCalledWith({ databaseEpoch: 3, projectId });
  });

  it("names the provider of each spec the Factory builds, reading the Factories of their projects", async () => {
    const line: AllProjectTasks = {
      boards: [
        {
          projectId,
          tasks: [
            spec("Login", "factory-building", "2026-12-02T00:00:00.000Z"),
            spec("Inbox", "factory-queued", "2026-12-01T00:00:00.000Z"),
            spec("Draft", "ready", "2026-12-01T00:00:00.000Z"),
          ],
        },
      ],
      omitted: 0,
    };
    const factory: Factory = {
      ...on,
      defaultProvider: "claude",
      providers: [
        { id: "claude", name: "Claude Code", ready: true },
        { id: "codex", name: "Codex", ready: true },
      ],
      items: [
        // Started with Codex; queued with Codex for its next build.
        { taskId: "Login-task", specId: "Login-spec", builtWith: "codex" },
        { taskId: "Inbox-task", specId: "Inbox-spec" },
      ],
    };
    const page = setup({ allTasks: vi.fn(async () => line), get: vi.fn(async () => factory) });
    await page.load();
    await settle();
    expect(page.api.get).toHaveBeenCalledWith({ databaseEpoch: 3, projectId });
    const read = page.render().find((node) => node.type === FactoryLineWork)?.props.read as {
      groups: LineGroup[];
    };
    const providerOf = (stage: string) =>
      read.groups.find((group) => group.stage === stage)?.rows[0]?.provider;
    expect(providerOf("factory-building")).toEqual({ name: "Codex", from: "build" });
    // Code60's default, as every spec without its own builds: no card names it.
    expect(providerOf("factory-queued")).toBeUndefined();
    // Draft and Ready name none: the provider is chosen when a spec is queued.
    expect(providerOf("ready")).toBeUndefined();
  });

  it("reads no Factory while no spec is queued or in the Factory's hands", async () => {
    const line: AllProjectTasks = {
      boards: [{ projectId, tasks: [spec("Draft", "ready", "2026-12-01T00:00:00.000Z")] }],
      omitted: 0,
    };
    const page = setup({ allTasks: vi.fn(async () => line) });
    await page.load();
    await settle();
    expect(page.api.get).not.toHaveBeenCalled();
  });

  it("says why the line could not be read", async () => {
    const page = setup({ allTasks: vi.fn(async () => Promise.reject(new Error("No database."))) });
    await page.load();
    const read = page.render().find((node) => node.type === FactoryLineWork)?.props.read;
    expect(read).toEqual({
      state: "failed",
      error: "Could not read every project's specs. No database.",
    });
  });

  it("draws each stage as a card of the flowchart whose titles open the spec, and says when a stage is empty", () => {
    const onOpenSpec = vi.fn();
    const onActions = vi.fn();
    const onNew = vi.fn();
    const groups = factoryLine(boards, projects);
    const building = groups.find((group) => group.name === "Building") as LineGroup;
    const shown = elements(
      harness().render(() =>
        FactoryLine({
          read: { state: "ready", groups },
          openLink: noLink,
          onOpenSpec,
          onActions,
          onNew,
          omitted: 2,
        }),
      ),
    );
    expect(shown.find((node) => node.type === FactoryLineFlow)?.props.groups).toEqual(groups);
    expect(shown.find((node) => node.type === FactoryLineFlow)?.props.openLink).toBe(noLink);
    harness().unmount();
    // The flowchart places a card per stage on its grid, in line order.
    const flow = elements(
      harness().render(() => FactoryLineFlow({ groups, openLink: noLink, onOpenSpec, onActions })),
    );
    expect(
      flow.filter((node) => node.type === FactoryLineStage).map((node) => node.props.group),
    ).toEqual(groups);
    expect(
      flow
        .filter((node) => node.type === FactoryLineStage)
        .every((node) => node.props.openLink === noLink),
    ).toBe(true);
    expect(
      flow
        .filter((node) => node.props.className === "factory-line-place")
        .map((node) => [
          node.props["data-stage"],
          (node.props.style as Record<string, unknown>)["--line-column"],
          (node.props.style as Record<string, unknown>)["--line-row"],
        ]),
    ).toEqual(
      groups.map((group) => [
        group.stage,
        linePlace(group.stage).column,
        linePlace(group.stage).row,
      ]),
    );
    harness().unmount();
    // The page has no title or header button: New spec is Intent's + button alone.
    expect(shown.some((node) => node.type === PageTitle)).toBe(false);
    expect(button(shown, "New spec")).toBeUndefined();
    // The line has no stage filter.
    expect(shown.some((node) => node.props.id === "factory-line-stage")).toBe(false);
    expect(text(shown.find((node) => node.props.className === "factory-line-omitted"))).toBe(
      "2 projects not shown",
    );
    harness().unmount();
    const stage = elements(
      harness().render(() =>
        FactoryLineStage({ group: building, openLink: noLink, onOpenSpec, onActions }),
      ),
    );
    // Each stage card carries its number on the line, the one its tab has on an open spec.
    expect(stage.filter((node) => node.type === "h2").map(text)).toEqual(["7 Building (2)"]);
    expect(text(stage.find((node) => node.props.className === "factory-line-number"))).toBe("7");
    expect(stage.some((node) => text(node) === "No specs.")).toBe(false);
    // A spec's title stands alone: its project is not put in front of it.
    expect(button(stage, "other: Login")).toBeUndefined();
    // Hovering a title shows all of it and its project.
    expect(button(stage, "Login")?.props.title).toBe("Login\nProject: other");
    expect(button(stage, "Login")?.props["aria-label"]).toBe("Login");
    click(button(stage, "Login"));
    expect(stage.some((node) => node.props.className === "factory-line-spec")).toBe(true);
    expect(onOpenSpec).toHaveBeenCalledWith(secondId, "Login-spec");
    // Each row's Actions open its menu under the button.
    const actions = stage.filter((node) => node.props["aria-label"] === "Actions for Login");
    expect(actions).toHaveLength(1);
    const bounds = { x: 1, y: 2, width: 3, height: 4 };
    call(actions[0]?.props.onClick, { currentTarget: { getBoundingClientRect: () => bounds } });
    expect(onActions).toHaveBeenCalledWith(building.rows[0], bounds);
    harness().unmount();
    // Without Actions or New spec the line offers neither.
    const plain = elements(
      harness().render(() =>
        FactoryLine({
          read: { state: "ready", groups },
          openLink: noLink,
          onOpenSpec,
        }),
      ),
    );
    expect(plain.some((node) => node.props.className === "factory-line-omitted")).toBe(false);
    const plainStage = elements(
      harness().render(() => FactoryLineStage({ group: building, openLink: noLink, onOpenSpec })),
    );
    expect(plainStage.some((node) => text(node) === "Actions")).toBe(false);
    expect(plainStage.some((node) => node.props["aria-label"] === "Add spec")).toBe(false);
    harness().unmount();
    // A building spec whose workflow was read shows its progress, as Mission Control does.
    const building0 = building.rows[0];
    if (!building0) throw new Error("Building has a spec.");
    // A spec whose provider is known names it under its title; hover and screen readers say why.
    const named = elements(
      harness().render(() =>
        FactoryLineStage({
          group: {
            ...building,
            rows: [{ ...building0, provider: { name: "Codex", from: "spec" } }],
          },
          openLink: noLink,
          onOpenSpec,
        }),
      ),
    );
    const label = named.find((node) => node.props.className === "factory-line-provider");
    expect(label?.props.title).toBe("Builds with Codex (chosen when queued)");
    expect(text(label as (typeof named)[number])).toBe("Builds with Codex");
    expect(plainStage.some((node) => node.props.className === "factory-line-provider")).toBe(false);
    harness().unmount();
    // A spec with a pull request shows GitHub's state icon and its number under its title.
    const pulledCard = elements(
      harness().render(() =>
        FactoryLineStage({
          group: {
            ...building,
            rows: [
              {
                ...building0,
                pull: { number: 12, url: "https://github.com/acme/app/pull/12", state: "merged" },
              },
            ],
          },
          openLink: noLink,
          onOpenSpec,
        }),
      ),
    );
    const pullLine = pulledCard.find((node) => node.props.className === "factory-line-pull");
    expect(pullLine?.props.title).toBe("Merged pull request #12");
    expect(text(pullLine as (typeof pulledCard)[number])).toBe("#12");
    expect(plainStage.some((node) => node.props.className === "factory-line-pull")).toBe(false);
    harness().unmount();
    const run = { id: "wf", name: "Login" } as unknown as NonNullable<LineRow["run"]>;
    const progress = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { ...building, rows: [{ ...building0, run }] },
          openLink: noLink,
          onOpenSpec,
        }),
      ),
    );
    // A building spec's workflow tasks are its pie's wedges, so the card draws no separate bar.
    expect(progress.some((node) => node.type === WorkflowStagesBar)).toBe(false);
    expect(progress.find((node) => node.props.className === "factory-line-spec")?.props).toEqual(
      expect.objectContaining({ "data-waiting": undefined }),
    );
    expect(progress.some((node) => text(node) === "Needs input")).toBe(false);
    harness().unmount();
    // A spec whose workflow waits on its Work Owner is not marked: no person answers it.
    const asking = {
      ...run,
      snapshot: {
        status: "needs_input",
        decisions: [{ id: "d", text: "Which table?", taskIndex: 0, kind: "question" }],
      },
    } as unknown as NonNullable<LineRow["run"]>;
    const waiting = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { ...building, rows: [{ ...building0, run: asking }] },
          openLink: noLink,
          onOpenSpec,
        }),
      ),
    );
    expect(
      waiting.find((node) => node.props.className === "factory-line-spec")?.props["data-waiting"],
    ).toBeUndefined();
    expect(waiting.some((node) => node.props.className === "sr-only")).toBe(false);
    harness().unmount();
    // Intent's + button opens New spec, and is off while New spec is.
    const draftStage = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { stage: "intent", name: "Intent", rows: [] },
          openLink: noLink,
          onOpenSpec,
          onNew,
        }),
      ),
    );
    const add = draftStage.find((node) => node.props["aria-label"] === "Add spec");
    expect(add?.props.title).toBe("Add spec");
    onNew.mockClear();
    call(add?.props.onClick);
    expect(onNew).toHaveBeenCalledOnce();
    harness().unmount();
    const offStage = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { stage: "intent", name: "Intent", rows: [] },
          openLink: noLink,
          onOpenSpec,
          onNew,
          newDisabled: true,
        }),
      ),
    );
    expect(offStage.find((node) => node.props["aria-label"] === "Add spec")?.props.disabled).toBe(
      true,
    );
    harness().unmount();
    const empty = elements(
      harness().render(() =>
        FactoryLine({
          read: { state: "ready", groups: [] },
          openLink: noLink,
          onOpenSpec,
          omitted: 1,
        }),
      ),
    );
    expect(empty.some((node) => text(node).startsWith("No specs"))).toBe(false);
    harness().unmount();
    // A title past 25 characters is cut there with an ellipsis; its full text stays its name.
    const long = "Make the Factory line readable at a glance";
    const longStage = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { ...building, rows: [{ ...building0, title: long }] },
          openLink: noLink,
          onOpenSpec,
        }),
      ),
    );
    const longOpen = button(longStage, "Make the Factory line rea…");
    expect(longOpen?.props["aria-label"]).toBe(long);
    expect(longOpen?.props.title).toBe(`${long}\nProject: other`);
    harness().unmount();
    // One spec lies open; a second turns the stage into a stack, most recent on top.
    const rowsOf = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...building0,
        specId: `spec-${index}`,
        title: `Spec ${index}`,
      }));
    const listClass = (count: number) => {
      const tree = elements(
        harness().render(() =>
          FactoryLineStage({
            group: { ...building, rows: rowsOf(count) },
            openLink: noLink,
            onOpenSpec,
          }),
        ),
      );
      const list = tree.find((node) => node.type === "ul");
      const order = tree.filter((node) => node.props.className === "factory-line-open").map(text);
      harness().unmount();
      return { className: list?.props.className, order };
    };
    expect(listClass(1).className).toBe("factory-line-specs");
    expect(listClass(2)).toEqual({
      className: "factory-line-specs factory-line-stacked",
      order: ["Spec 0", "Spec 1"],
    });
    expect(listClass(4)).toEqual({
      className: "factory-line-specs factory-line-stacked",
      order: ["Spec 0", "Spec 1", "Spec 2", "Spec 3"],
    });
    // A stack has a button at its card's upper right that opens and closes it. Nothing else does:
    // not the pointer passing over it, nor a double-click.
    const stageOf = (count: number, open: boolean, onToggle?: () => void) => {
      const tree = elements(
        harness().render(() =>
          FactoryLineStage({
            group: { ...building, rows: rowsOf(count) },
            openLink: noLink,
            onOpenSpec,
            open,
            onToggle,
          }),
        ),
      );
      harness().unmount();
      return {
        toggle: tree.find((node) => node.props["aria-label"] === "All Building specs"),
        list: tree.find((node) => node.type === "ul"),
      };
    };
    const onToggle = vi.fn();
    const shut = stageOf(4, false, onToggle);
    expect(shut.toggle?.props).toMatchObject({ "aria-expanded": false, title: "Open" });
    expect(shut.toggle?.props["aria-controls"]).toBe(shut.list?.props.id);
    expect(shut.list?.props["data-open"]).toBeUndefined();
    for (const handler of ["onDoubleClick", "onMouseDown", "onMouseEnter", "title"])
      expect(shut.list?.props[handler]).toBeUndefined();
    click(shut.toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
    const wide = stageOf(4, true, onToggle);
    expect(wide.toggle?.props).toMatchObject({ "aria-expanded": true, title: "Close" });
    expect(wide.list?.props["data-open"]).toBe("");
    // Nothing to open: a single spec has no button, and neither has a line without one.
    expect(stageOf(1, true, onToggle).toggle).toBeUndefined();
    expect(stageOf(1, true, onToggle).list?.props["data-open"]).toBeUndefined();
    expect(stageOf(2, false, onToggle).toggle?.props["aria-expanded"]).toBe(false);
    expect(stageOf(4, false).toggle).toBeUndefined();
    // The flowchart remembers which stages are open in the browser and tells each stage's card.
    const stored = new Map<string, string>([["code60.factoryLineOpen", '["done"]']]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
    const stages = () =>
      elements(
        harness().render(() => FactoryLineFlow({ groups, openLink: noLink, onOpenSpec })),
      ).filter((node) => node.type === FactoryLineStage);
    const stageOfNode = (node: Node) => (node.props.group as LineGroup).stage;
    const openStages = () =>
      stages()
        .filter((node) => node.props.open)
        .map(stageOfNode);
    expect(openStages()).toEqual(["done"]);
    call(stages().find((node) => stageOfNode(node) === "ready")?.props.onToggle);
    expect(openStages().sort()).toEqual(["done", "ready"]);
    expect(stored.get("code60.factoryLineOpen")).toBe('["done","ready"]');
    call(stages().find((node) => stageOfNode(node) === "done")?.props.onToggle);
    expect(openStages()).toEqual(["ready"]);
    expect(stored.get("code60.factoryLineOpen")).toBe('["ready"]');
    harness().unmount();
    vi.unstubAllGlobals();
    // A stage's name is a button that lists every spec of the stage in a dialog; the card and its
    // list are still titled by the stage alone.
    const onList = vi.fn();
    const titled = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { ...building, rows: rowsOf(4) },
          openLink: noLink,
          onOpenSpec,
          onList,
        }),
      ),
    );
    harness().unmount();
    const name = titled.find((node) => node.props.className === "factory-line-list");
    expect(text(name)).toBe("7 Building");
    expect(name?.props).toMatchObject({ type: "button", "aria-haspopup": "dialog" });
    expect(titled.find((node) => node.type === "section")?.props["aria-labelledby"]).toBe(
      name?.props.id,
    );
    click(name);
    expect(onList).toHaveBeenCalledTimes(1);
    // The flowchart shows the dialog for the stage whose name was selected, until it is closed.
    const listedIn = () => {
      const tree = elements(
        harness().render(() => FactoryLineFlow({ groups, openLink: noLink, onOpenSpec })),
      );
      return {
        tree,
        dialog: tree.find((node) => node.type === FactoryStageSpecs),
      };
    };
    expect(listedIn().dialog).toBeUndefined();
    call(
      listedIn().tree.find(
        (node) => node.type === FactoryLineStage && stageName(node) === "Building",
      )?.props.onList,
    );
    expect(listedIn().dialog?.props.group).toBe(building);
    call(listedIn().dialog?.props.onClose);
    expect(listedIn().dialog).toBeUndefined();
    harness().unmount();
    // The dialog lists the stage's specs, most recent listed, each with its project.
    const many = { ...building, rows: rowsOf(4).map((row, n) => ({ ...row, title: `Fix ${n}` })) };
    many.rows[3] = { ...many.rows[3], title: "Add Search" } as (typeof many.rows)[number];
    const onClose = vi.fn();
    const openedSpec = vi.fn();
    const dialog = () =>
      elements(
        harness().render(() => FactoryStageSpecs({ group: many, onOpenSpec: openedSpec, onClose })),
      );
    const titles = (tree: Node[]) =>
      tree.filter((node) => node.props.className === "factory-line-open").map(text);
    const listed = dialog();
    expect(listed.find((node) => node.type === Modal)?.props).toMatchObject({
      title: "Building (4)",
      className: "factory-stage-modal",
      passive: true,
    });
    expect(titles(listed)).toEqual(["Fix 0", "Fix 1", "Fix 2", "Add Search"]);
    expect(
      listed.filter((node) => node.props.className === "factory-stage-project").map(text),
    ).toEqual(Array(4).fill(building0.project));
    // Typing narrows the list by title, whatever the letter case, and says how many match.
    const search = listed.find((node) => node.props.placeholder === "Search by title");
    call(search?.props.onChange, { target: { value: "  SEARCH add " } });
    const narrowed = dialog();
    expect(titles(narrowed)).toEqual(["Add Search"]);
    expect(text(narrowed.find((node) => node.props.role === "status"))).toBe("1 of 4 specs match.");
    // A spec's title opens it and closes the dialog.
    click(narrowed.find((node) => node.props.className === "factory-line-open"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openedSpec).toHaveBeenCalledWith(many.rows[3]?.projectId, many.rows[3]?.specId);
    call(narrowed.find((node) => node.props.placeholder === "Search by title")?.props.onChange, {
      target: { value: "nothing like it" },
    });
    expect(dialog().some((node) => text(node) === "No specs match.")).toBe(true);
    call(dialog().find((node) => node.props.placeholder === "Search by title")?.props.onClear);
    expect(titles(dialog())).toHaveLength(4);
    harness().unmount();
    // An empty stage says so, with nothing to search.
    const hollow = elements(
      harness().render(() =>
        FactoryStageSpecs({
          group: { stage: "done", name: "Done", rows: [] },
          onOpenSpec: openedSpec,
          onClose,
        }),
      ),
    );
    harness().unmount();
    expect(hollow.some((node) => text(node) === "No specs in Done.")).toBe(true);
    expect(
      hollow.find((node) => node.props.placeholder === "Search by title")?.props.disabled,
    ).toBe(true);
    // An empty stage shows only its heading.
    const none = elements(
      harness().render(() =>
        FactoryLineStage({
          group: { stage: "done", name: "Done", rows: [] },
          openLink: noLink,
          onOpenSpec,
        }),
      ),
    );
    expect(none.filter((node) => node.type === "h2").map(text)).toEqual(["10 Done (0)"]);
    expect(none.some((node) => text(node) === "No specs.")).toBe(false);
    expect(none.some((node) => node.props.className === "factory-line-specs")).toBe(false);
    expect(text(empty.find((node) => node.props.className === "factory-line-omitted"))).toMatch(
      /^1 project not shown$/,
    );
  });
});

describe("Actions and New spec on the line", () => {
  const spec = (n: number, status: ProjectTask["status"], position = 0): ProjectTask => ({
    id: `00000000-0000-4000-8000-00000000030${n}`,
    specId: `00000000-0000-4000-8000-00000000040${n}`,
    name: `Spec ${n}`,
    status,
    tags: [],
    position,
    revision: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  const ready = spec(1, "ready");
  const queuedA = spec(2, "factory-queued");
  const queuedB = spec(3, "factory-queued", 1);
  const all: AllProjectTasks = {
    boards: [
      { projectId, tasks: [ready] },
      { projectId: secondId, tasks: [queuedA, queuedB] },
    ],
    omitted: 0,
  };
  const projects = [
    { id: projectId, path: "/code/app", active: false, loaded: false },
    { id: secondId, path: "/code/other", active: true, loaded: true },
  ];
  /** The line over `read`; `closed` leaves it without a database. */
  function lineSetup({ read = all as AllProjectTasks | undefined, closed = false } = {}) {
    const databaseEpoch = closed ? undefined : 3;
    const created = spec(4, "spec");
    const api = {
      projectTasks: vi.fn(async () => ({ tasks: [] as ProjectTask[] })),
      saveProjectTask: vi.fn(async () => ({ tasks: [created, ready] })),
      moveProjectTask: vi.fn(async () => ({ tasks: [] as ProjectTask[] })),
      reorderProjectTask: vi.fn(async () => ({
        tasks: [
          { ...queuedB, position: 0 },
          { ...queuedA, position: 1 },
        ],
      })),
      deleteProjectTask: vi.fn(async () => ({ tasks: [] as ProjectTask[] })),
    };
    const specs = {
      open: vi.fn(),
      queue: vi.fn(async () => ({ tasks: [] as ProjectTask[] })),
    };
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          FactoryLineWork({
            openLink: noLink,
            api: api as unknown as ProjectTasksApi,
            specs,
            projects,
            databaseEpoch,
            all: read,
            read: { state: "ready", groups: read ? factoryLine(read, projects) : [] },
          }),
        ),
      );
      return tree;
    };
    const find = (type: unknown) =>
      tree.find((node) => node.type === type)?.props as Record<string, unknown> | undefined;
    const row = (task: ProjectTask) =>
      factoryLine(all, projects)
        .flatMap((group) => group.rows)
        .find((entry) => entry.task.id === task.id) as LineRow;
    /** Opens a row's Actions and returns them. */
    const menu = (task: ProjectTask) => {
      call(find(FactoryLine)?.onActions, row(task), { x: 1, y: 2, width: 3, height: 4 });
      render();
      return ((find(AnchoredMenu)?.groups ?? []) as TaskAction[][]).flat();
    };
    const action = (task: ProjectTask, label: string) => {
      const found = menu(task).find((item) => item.label === label);
      if (!found) throw new Error(`Missing ${label}`);
      return found;
    };
    return { api, specs, created, render, find, menu, action };
  }

  it("takes a spec's next step when play is pressed on its card", async () => {
    const line = lineSetup();
    line.render();
    const approve = vi.fn(async () => ({}));
    const resume = vi.fn(async () => ({}));
    Object.assign(line.specs, { approve, resume });
    const onPull = vi.fn(async () => ({}));
    const rowOf = (task: ProjectTask, fields: Partial<LineRow>): LineRow => ({
      projectId: task === ready ? projectId : secondId,
      project: "app",
      specId: task.specId,
      title: task.name,
      updatedAt: task.updatedAt,
      task,
      ...fields,
    });
    const tree = () =>
      elements(
        harness().render(() =>
          FactoryLineWork({
            openLink: noLink,
            api: line.api as unknown as ProjectTasksApi,
            specs: line.specs,
            projects,
            databaseEpoch: 3,
            all,
            read: { state: "ready", groups: [] },
            onPull,
          }),
        ),
      );
    const play = (row: LineRow) => {
      const props = tree().find((node) => node.type === FactoryLine)?.props as {
        openLink: unknown;
        onPlay(row: LineRow): void;
      };
      expect(props.openLink).toBe(noLink);
      props.onPlay(row);
    };
    // Writing a step opens the spec, where its assistant writes it.
    play(
      rowOf(ready, {
        advance: { action: { kind: "write", step: "design" }, label: "Write design" },
      }),
    );
    expect(line.specs.open).toHaveBeenCalledWith({
      project: projectId,
      specId: ready.specId,
      play: true,
    });
    // Approving happens in place, at the revision the line read.
    const summary = { id: ready.specId, revision: 7 } as never;
    play(
      rowOf(ready, { spec: summary, advance: { action: { kind: "approve" }, label: "Approve" } }),
    );
    await settle();
    expect(approve).toHaveBeenCalledWith({ ...identity, id: ready.specId, revision: 7 });
    // A Ready spec is queued, as its Actions would.
    play(rowOf(ready, { advance: { action: { kind: "queue" }, label: "Add to Factory queue" } }));
    await settle();
    expect(line.specs.queue).toHaveBeenCalledWith({ ...identity, taskId: ready.id, revision: 1 });
    // A queued spec is pulled now, in its own project.
    play(rowOf(queuedA, { advance: { action: { kind: "pull" }, label: "Pull now" } }));
    await settle();
    expect(onPull).toHaveBeenCalledExactlyOnceWith(secondId);
    // A spec that needs attention continues from where it stopped.
    play(rowOf(queuedA, { advance: { action: { kind: "continue" }, label: "Continue" } }));
    await settle();
    expect(resume).toHaveBeenCalledWith({
      projectId: secondId,
      databaseEpoch: 3,
      taskId: queuedA.id,
      revision: 1,
    });
    // A spec that cannot advance does nothing.
    line.specs.open.mockClear();
    play(rowOf(ready, { advance: { label: "Done" } }));
    play(rowOf(ready, {}));
    expect(line.specs.open).not.toHaveBeenCalled();
  });

  it("offers each row the Projects list's Actions and changes the spec in its own project", async () => {
    const line = lineSetup();
    line.render();
    expect(line.menu(ready).map((item) => item.label)).toEqual([
      "Edit",
      "Open spec",
      "Add to Factory queue",
      "Mark done",
      "Delete",
    ]);
    expect(line.find(AnchoredMenu)?.label).toBe("More actions for Spec 1");
    line.action(ready, "Open spec").run();
    expect(line.specs.open).toHaveBeenCalledWith({ project: projectId, specId: ready.specId });
    line.render();
    expect(line.find(AnchoredMenu)).toBeUndefined();

    line.action(ready, "Add to Factory queue").run();
    expect(line.specs.queue).toHaveBeenCalledWith({
      ...identity,
      taskId: ready.id,
      revision: 1,
    });
    await settle();
    line.render();
    line.action(ready, "Mark done").run();
    expect(line.api.moveProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: ready.id,
      revision: 1,
      to: "done",
    });
    await settle();
    line.render();
    line.action(ready, "Delete").run();
    expect(line.api.deleteProjectTask).toHaveBeenCalledWith({ ...identity, id: ready.id });
    await settle();
  });

  it("reorders another project's queue in that project", async () => {
    const line = lineSetup();
    line.render();
    const labels = line.menu(queuedA).map((item) => item.label);
    expect(labels).toContain("Move down");
    expect(labels).toContain("Back to Ready");
    line.action(queuedA, "Move down").run();
    expect(line.api.reorderProjectTask).toHaveBeenCalledWith({
      projectId: secondId,
      databaseEpoch: 3,
      id: queuedA.id,
      revision: 1,
      index: 1,
    });
    await settle();
    line.render();
    expect(text(line.render().find((node) => node.props.role === "status"))).toBe(
      "Moved Spec 2 to position 2 of 2 in Queued.",
    );
  });

  it("edits a spec in its project, and names why an action failed", async () => {
    const line = lineSetup();
    line.render();
    line.action(queuedA, "Edit").run();
    line.render();
    const dialog = () => line.find(ProjectTaskDialog) as Record<string, unknown>;
    expect(dialog()).toMatchObject({ editing: true, initial: { name: "Spec 2" } });
    // Editing asks for no project.
    expect(dialog().project).toBeUndefined();
    call(dialog().onSave, { name: "Spec two", description: "", tags: [] });
    expect(line.api.saveProjectTask).toHaveBeenCalledWith({
      projectId: secondId,
      databaseEpoch: 3,
      id: queuedA.id,
      revision: 1,
      name: "Spec two",
      description: "",
      tags: [],
    });
    await settle();
    line.render();
    expect(line.find(ProjectTaskDialog)).toBeUndefined();
    // An edit opens no spec.
    expect(line.specs.open).not.toHaveBeenCalled();

    line.specs.queue.mockRejectedValueOnce(new Error("Approve every step of the spec first."));
    line.action(ready, "Add to Factory queue").run();
    await settle();
    line.render();
    expect(line.find(ErrorNotice)).toMatchObject({
      message: "Could not add the spec to the Factory queue. Approve every step of the spec first.",
    });
  });

  it("makes a new spec in the chosen project and opens it", async () => {
    const line = lineSetup();
    line.render();
    expect(line.find(FactoryLine)?.newDisabled).toBe(false);
    call(line.find(FactoryLine)?.onNew);
    line.render();
    const dialog = () => line.find(ProjectTaskDialog) as Record<string, unknown>;
    // The first known project is chosen, not the active one, and another can be.
    expect(dialog().editing).toBe(false);
    expect(dialog().project).toMatchObject({ value: projectId, projects });
    call((dialog().project as Record<string, unknown>).onChoose, secondId);
    line.render();
    expect((dialog().project as Record<string, unknown>).value).toBe(secondId);
    call((dialog().project as Record<string, unknown>).onChoose, projectId);
    line.render();
    call(dialog().onSave, { name: "Spec 4", description: "Why", tags: [] });
    expect(line.api.saveProjectTask).toHaveBeenCalledWith({
      ...identity,
      name: "Spec 4",
      description: "Why",
      tags: [],
    });
    await settle();
    line.render();
    expect(line.find(ProjectTaskDialog)).toBeUndefined();
    // The one spec the save added opens on the Specs page.
    expect(line.specs.open).toHaveBeenCalledExactlyOnceWith({
      project: projectId,
      specId: line.created.specId,
    });
  });

  it("reads a project the line did not list before it changes it, and waits for a database", async () => {
    const line = lineSetup({ read: { boards: [], omitted: 1 } });
    line.render();
    expect(line.find(FactoryLine)?.omitted).toBe(1);
    call(line.find(FactoryLine)?.onNew);
    line.render();
    expect(line.api.projectTasks).toHaveBeenCalledWith(identity);
    // Cancel closes the dialog.
    call((line.find(ProjectTaskDialog) as Record<string, unknown>).onClose);
    line.render();
    expect(line.find(ProjectTaskDialog)).toBeUndefined();
    harness().unmount();

    const closed = lineSetup({ closed: true });
    closed.render();
    expect(closed.find(FactoryLine)?.newDisabled).toBe(true);
    call(closed.find(FactoryLine)?.onNew);
    closed.render();
    expect(closed.find(ProjectTaskDialog)).toBeUndefined();
  });
});

describe("Open Workflow on a project's Factory", () => {
  const taskId = "00000000-0000-4000-8000-000000000401";
  const specId = "00000000-0000-4000-8000-000000000501";
  const task = (status: string) =>
    ({
      id: taskId,
      specId,
      name: "Task",
      status,
      tags: [],
      position: 0,
      revision: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    }) as unknown as ProjectTask;
  const building: Factory = {
    ...on,
    items: [{ taskId, specId, workflowId: "workflow-1" }],
  };
  const record = { id: "workflow-1" } as unknown as WorkflowRead;
  /** Every Open Workflow button the open detail page shows, rendered down to its rows. */
  const openButtons = (page: ReturnType<typeof detailSetup>) => {
    const props = page.detail();
    if (!props) throw new Error("No detail page");
    const flow = elements(FactoryDetail(props as Parameters<typeof FactoryDetail>[0])).find(
      (node) => node.type === FactoryFlow,
    );
    if (!flow) return [];
    return elements(FactoryFlow(flow.props as Parameters<typeof FactoryFlow>[0]))
      .filter((node) => node.type === FactoryStageCard)
      .flatMap((card) =>
        elements(FactoryStageCard(card.props as Parameters<typeof FactoryStageCard>[0])),
      )
      .filter((node) => text(node) === "Open workflow" && "onClick" in node.props);
  };
  const notice = (page: ReturnType<typeof detailSetup>) =>
    elements(FactoryDetail(page.detail() as Parameters<typeof FactoryDetail>[0])).find(
      (node) => node.type === ErrorNotice,
    )?.props.message;
  const opened = async (result: Partial<FactoryApi>) => {
    const page = detailSetup({
      get: vi.fn(async () => building),
      tasks: vi.fn(async () => ({ tasks: [task("factory-building")] })),
      ...result,
    });
    await page.load();
    return page;
  };
  const select = async (page: ReturnType<typeof detailSetup>) => {
    const [open] = openButtons(page);
    expect(open?.props.disabled).toBe(false);
    call(open?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    await settle();
    page.render();
  };
  const readOnly = (api: ReturnType<typeof detailSetup>["api"]) => {
    for (const name of ["setEnabled", "saveSettings", "queue"] as const)
      expect(api[name], name).not.toHaveBeenCalled();
  };

  it("says which provider builds a spec, by name, and where that choice comes from", () => {
    const providers = [
      { id: "claude", name: "Claude Code", ready: true },
      { id: "codex", name: "Codex", ready: true },
    ];
    const shown = (
      status: ProjectTask["status"],
      item: Factory["items"][number],
      factory: Partial<Factory> = {},
    ) =>
      factoryStages([task(status)], { ...building, providers, ...factory, items: [item] }).find(
        (stage) => stage.specs.length > 0,
      )?.specs[0]?.buildsWith;
    // Queued: the provider it would start with now, and why.
    expect(shown("factory-queued", { taskId, specId, provider: "codex" })).toBe(
      "Builds with Codex (chosen when queued)",
    );
    const setting = { settings: { ...building.settings, provider: "codex" } };
    expect(shown("factory-queued", { taskId, specId }, setting)).toBe(
      "Builds with Codex (the Factory's Build with)",
    );
    expect(shown("factory-queued", { taskId, specId }, { defaultProvider: "claude" })).toBe(
      "Builds with Claude Code (Code60's default)",
    );
    // A queued spec says what it would start with now, not what its last build started with.
    expect(
      shown(
        "factory-queued",
        { taskId, specId, builtWith: "claude" },
        { defaultProvider: "claude", ...setting },
      ),
    ).toBe("Builds with Codex (the Factory's Build with)");
    // Once started: the provider the build started with, whatever the settings say since.
    expect(
      shown(
        "factory-building",
        { taskId, specId, workflowId: "workflow-1", builtWith: "codex" },
        {
          defaultProvider: "claude",
        },
      ),
    ).toBe("Builds with Codex");
    // A build an older release started saved none: the same order as Queued stands in.
    expect(
      shown(
        "factory-review",
        { taskId, specId, workflowId: "workflow-1" },
        { defaultProvider: "claude" },
      ),
    ).toBe("Builds with Claude Code (Code60's default)");
    // Without Code60's list the id stands in for the name; with nothing to name, nothing shows.
    expect(
      shown("factory-building", { taskId, specId, builtWith: "codex" }, { providers: undefined }),
    ).toBe("Builds with codex");
    expect(shown("factory-building", { taskId, specId })).toBeUndefined();
    const stages = factoryStages([task("factory-building")], {
      ...building,
      providers,
      items: [{ taskId, specId, workflowId: "workflow-1", builtWith: "codex" }],
    });
    const card = stages.find((stage) => stage.id === "factory-building");
    if (!card) throw new Error("No Building stage");
    const nodes = elements(FactoryStageCard({ stage: card, onOpenSpec: undefined }));
    expect(nodes.some((node) => text(node) === "Builds with Codex")).toBe(true);
  });

  it("opens a found workflow once, and writes nothing", async () => {
    const page = await opened({ readWorkflow: vi.fn(async () => record) });
    await select(page);
    expect(page.api.readWorkflow).toHaveBeenCalledExactlyOnceWith("workflow-1");
    expect(page.onOpenWorkflow).toHaveBeenCalledExactlyOnceWith("workflow-1");
    expect(page.detail()?.workflowError).toBeUndefined();
    expect(page.detail()?.opening).toBe(false);
    readOnly(page.api);
  });

  it("stays on the page with a notice when the workflow is missing or cannot be read", async () => {
    const missing = await opened({ readWorkflow: vi.fn(async () => null) });
    await select(missing);
    expect(missing.onOpenWorkflow).not.toHaveBeenCalled();
    expect(notice(missing)).toBe(
      "Could not find this spec's workflow. It may have been removed after its build finished.",
    );
    readOnly(missing.api);
    harness().unmount();

    const readWorkflow = vi
      .fn<(id: string) => Promise<WorkflowRead | null>>()
      .mockRejectedValueOnce(new Error("No database."));
    const failing = await opened({ readWorkflow });
    await select(failing);
    expect(failing.onOpenWorkflow).not.toHaveBeenCalled();
    expect(notice(failing)).toBe("Could not open the workflow. No database.");
    readOnly(failing.api);
    // A new click clears it while the check runs.
    let found: (value: WorkflowRead | null) => void = () => undefined;
    readWorkflow.mockImplementationOnce(
      () => new Promise<WorkflowRead | null>((resolve) => (found = resolve)),
    );
    call(openButtons(failing)[0]?.props.onClick, { stopPropagation: vi.fn() });
    failing.render();
    expect(failing.detail()?.workflowError).toBeUndefined();
    found(record);
    await vi.waitFor(() => expect(failing.onOpenWorkflow).toHaveBeenCalledOnce());
  });

  it("disables every Open Workflow button while a check is pending", async () => {
    let found: (value: WorkflowRead | null) => void = () => undefined;
    const page = await opened({
      readWorkflow: vi.fn(() => new Promise<WorkflowRead | null>((resolve) => (found = resolve))),
    });
    const [open] = openButtons(page);
    call(open?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    expect(page.detail()?.opening).toBe(true);
    const pending = openButtons(page);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every((node) => node.props.disabled === true)).toBe(true);
    // A second click while it waits does nothing.
    call(pending[0]?.props.onClick, { stopPropagation: vi.fn() });
    found(record);
    await vi.waitFor(() => {
      page.render();
      expect(page.detail()?.opening).toBe(false);
    });
    expect(page.api.readWorkflow).toHaveBeenCalledOnce();
    expect(page.onOpenWorkflow).toHaveBeenCalledOnce();
    expect(openButtons(page)[0]?.props.disabled).toBe(false);
  });

  it("does nothing when the Factory closes before its check ends, and reopens clear", async () => {
    const pending: ((value: WorkflowRead | null) => void)[] = [];
    const readWorkflow = vi.fn(
      () => new Promise<WorkflowRead | null>((resolve) => pending.push(resolve)),
    );
    const page = await opened({ readWorkflow });
    // A found record after the Factory closed does not navigate.
    call(openButtons(page)[0]?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    expect(page.detail()?.opening).toBe(true);
    await page.reopen();
    // The check still running from the last visit does not hold this visit's buttons.
    expect(page.detail()?.opening).toBe(false);
    expect(openButtons(page)[0]?.props.disabled).toBe(false);
    pending[0]?.(record);
    await settle();
    expect(page.onOpenWorkflow).not.toHaveBeenCalled();

    // A missing record or a failed read after it closed shows nothing when it opens again.
    call(openButtons(page)[0]?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    await page.reopen();
    pending[1]?.(null);
    await settle();
    page.render();
    expect(page.detail()?.workflowError).toBeUndefined();
    call(openButtons(page)[0]?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    await page.reopen();
    expect(page.detail()?.workflowError).toBeUndefined();

    // An error from this visit clears when the Factory closes and opens again.
    call(openButtons(page)[0]?.props.onClick, { stopPropagation: vi.fn() });
    pending[3]?.(null);
    await settle();
    page.render();
    expect(page.detail()?.workflowError).toBeTruthy();
    await page.reopen();
    expect(page.detail()?.workflowError).toBeUndefined();
    expect(page.onOpenWorkflow).not.toHaveBeenCalled();
  });

  it("names why a check that failed could not open, only while the Factory is shown", async () => {
    const readWorkflow = vi.fn<(id: string) => Promise<WorkflowRead | null>>();
    let fail: (cause: Error) => void = () => undefined;
    readWorkflow.mockImplementation(
      () => new Promise<WorkflowRead | null>((_, reject) => (fail = reject)),
    );
    const page = await opened({ readWorkflow });
    call(openButtons(page)[0]?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    await page.reopen();
    fail(new Error("No database."));
    await settle();
    page.render();
    expect(page.detail()?.workflowError).toBeUndefined();
  });

  it("enables a spec's button once the Factory moves it to Building with a workflow", async () => {
    const get = vi.fn(
      async (): Promise<Factory> => ({
        ...on,
        items: [{ taskId, specId }],
      }),
    );
    const tasks = vi.fn(async () => ({ tasks: [task("factory-queued")] }));
    const page = await opened({ get, tasks, readWorkflow: vi.fn(async () => record) });
    expect(openButtons(page).map((node) => node.props.disabled)).toEqual([true]);
    get.mockResolvedValue(building);
    tasks.mockResolvedValue({ tasks: [task("factory-building")] });
    await page.raise();
    expect(openButtons(page).map((node) => node.props.disabled)).toEqual([false]);
    await select(page);
    expect(page.onOpenWorkflow).toHaveBeenCalledExactlyOnceWith("workflow-1");
    // Only reads ran: the Factory, the line's gates, its tasks and the workflow.
    const called = Object.entries(page.api)
      .filter(([, fn]) => (fn as { mock: { calls: unknown[] } }).mock.calls.length > 0)
      .map(([name]) => name)
      .sort();
    expect(called).toEqual(["get", "line", "readWorkflow", "tasks"]);
  });
});

describe("Factory settings dialog", () => {
  const form = (factory: Factory, onSave = vi.fn()) =>
    elements(harness().render(() => FactorySettingsForm({ factory, onSave })));
  const submit = (tree: Node[]) => {
    const node = tree.find((entry) => entry.type === "form");
    if (typeof node?.props.onSubmit !== "function") throw new Error("No form");
    node.props.onSubmit({ preventDefault: () => undefined });
  };

  it("shows what the Factory last did, its switch and every settings group", () => {
    const noted: Factory = {
      ...on,
      items: [
        {
          taskId: projectId,
          specId: projectId,
          taskName: "Inbox alerts",
          note: "The build failed.",
        },
      ],
    };
    const tree = form(noted);
    expect(tree.filter((node) => node.type === "li").map(text)).toEqual([
      "Inbox alerts: The build failed.",
    ]);
    expect(tree.find((node) => node.props.id === "factory-enabled")?.props).toMatchObject({
      labelText: "Factory",
      checked: true,
    });
    // The Factory is on and its agents must ask, so most builds fail.
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(true);
    expect(tree.filter((node) => node.props.group).map((node) => node.props.group)).toEqual([
      "build",
      "review",
      "merge",
    ]);
  });

  it("keeps a draft, marks a wrong field and saves a right one with the switch", () => {
    const onSave = vi.fn();
    let tree = form(off, onSave);
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(false);
    const switchTo = (checked: boolean) =>
      call(tree.find((node) => node.props.id === "factory-enabled")?.props.onChange, checked);
    switchTo(true);
    tree = form(off, onSave);
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(true);
    const groups = () => tree.filter((node) => node.props.group);
    const build = groups()[0]?.props.onChange as (patch: object) => void;
    build({ everyMinutes: "0" });
    tree = form(off, onSave);
    submit(tree);
    tree = form(off, onSave);
    expect(groups()[0]?.props.problem).toEqual({
      field: "everyMinutes",
      message: "Enter a whole number from 1 to 1440.",
    });
    expect(onSave).not.toHaveBeenCalled();
    build({ everyMinutes: "30", autoApprove: true });
    tree = form(off, onSave);
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(false);
    submit(tree);
    expect(onSave).toHaveBeenCalledWith({ ...settings, everyMinutes: 30, autoApprove: true }, true);
    tree = form(off, onSave);
    expect(groups()[0]?.props.problem).toBeUndefined();
  });

  it("offers Build with from Code60's providers and saves the one chosen", () => {
    const providers = [
      { id: "claude", name: "Claude Code", ready: true },
      { id: "codex", name: "Codex", ready: false },
    ];
    const onSave = vi.fn();
    let tree = form({ ...off, providers }, onSave);
    const build = () => tree.filter((node) => node.props.group)[0]?.props;
    expect(build()?.providers).toBe(providers);
    call(build()?.onChange, { provider: "codex" });
    tree = form({ ...off, providers }, onSave);
    submit(tree);
    expect(onSave).toHaveBeenCalledWith({ ...settings, provider: "codex" }, false);

    const onChange = vi.fn();
    const fields = (draft = settingsDraft(settings), listed?: typeof providers) =>
      elements(
        FactoryFields({
          group: "build",
          draft,
          problem: undefined,
          ...(listed ? { providers: listed } : {}),
          onChange,
        }),
      );
    const select = fields(undefined, providers).find(
      (node) => node.props.labelText === "Build with",
    );
    expect(elements(select?.props.children).map((node) => node.props.text)).toEqual([
      "Code60's default provider",
      "Claude Code",
      "Codex (not connected)",
    ]);
    call(select?.props.onChange, { target: { value: "claude" } });
    expect(onChange).toHaveBeenCalledWith({ provider: "claude" });
    // A saved provider Code60 no longer lists stays a choice, so it is never dropped unseen.
    const kept = fields({ ...settingsDraft(settings), provider: "droid" }, providers).find(
      (node) => node.props.labelText === "Build with",
    );
    expect(elements(kept?.props.children).at(-1)?.props.text).toBe("droid (not available)");
    // The New Factory wizard has no providers to offer: it leaves Build with out.
    expect(fields().some((node) => node.props.labelText === "Build with")).toBe(false);
  });

  it("shows reading, failure and the form, with Save only for a read Factory", () => {
    const page = (
      factory: FactoryRead,
      options: { error?: string; busy?: boolean; tasks?: FactoryTasksRead } = {},
    ) =>
      elements(
        FactoryDetail({
          open: true,
          factory,
          tasks: options.tasks ?? { state: "ready", tasks: [] },
          busy: options.busy ?? false,
          error: options.error,
          onSave: vi.fn(),
        }),
      );
    const loading = page({ state: "loading" });
    // No title or tabs of its own: it sits on its project's Settings tab, its stages below.
    expect(loading.some((node) => node.props.page === "projects")).toBe(false);
    expect(
      loading.some((node) => (node.type as { displayName?: string }).displayName === "Tab"),
    ).toBe(false);
    expect(loading.some((node) => node.type === "h3")).toBe(false);
    expect(loading.some((node) => text(node) === "Reading the Factory…")).toBe(true);
    expect(button(loading, "Save")).toBeUndefined();
    expect(
      page({ state: "ready", factory: on }, { tasks: { state: "loading" } }).some(
        (node) => text(node) === "Reading the specs…",
      ),
    ).toBe(true);
    const failed = page({ state: "failed", error: "Could not read the Factory." });
    expect(failed.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not read the Factory.",
    );
    const ready = page({ state: "ready", factory: on }, { error: "Could not save the settings." });
    expect(ready.find((node) => node.type === FactorySettingsForm)?.props.factory).toBe(on);
    expect(ready.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not save the settings.",
    );
    expect(button(ready, "Save")?.props).toMatchObject({
      type: "submit",
      form: "factory-settings-form",
      disabled: false,
    });
    expect(
      button(page({ state: "ready", factory: on }, { busy: true }), "Save")?.props.disabled,
    ).toBe(true);
  });

  it("lists every stage, each spec opening on the Specs page", () => {
    const task = (n: number, status: string, position = 0) => ({
      id: `00000000-0000-4000-8000-00000000000${n}`,
      specId: `00000000-0000-4000-8000-00000000010${n}`,
      name: `Task ${n}`,
      status,
      tags: [],
      position,
      revision: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const tasks = [
      task(1, "factory-queued", 1),
      task(2, "factory-queued", 0),
      task(3, "factory-review"),
      task(4, "done"),
      task(5, "done"),
      task(6, "spec"),
      task(7, "ready", 3),
      task(8, "running"),
    ] as unknown as ProjectTask[];
    const factory: Factory = {
      ...on,
      items: [
        {
          taskId: task(3, "").id,
          specId: task(3, "").specId,
          pull: 12,
          note: "Reviewer asked for tests.",
        },
        { taskId: task(4, "").id, specId: task(4, "").specId },
      ],
    };
    const stages = factoryStages(tasks, factory);
    // Pipeline order, Draft first and Done last; Queued in queue order; Done only for tasks
    // the Factory handled. A manual run is in no stage.
    expect(stages.map((stage) => [stage.name, stage.specs.map((spec) => spec.name)])).toEqual([
      ["Draft", ["Task 7", "Task 6"]],
      ["Queued", ["Task 2", "Task 1"]],
      ["Building", []],
      ["In review", ["Task 3"]],
      ["Deploying", []],
      ["Needs attention", []],
      ["Done", ["Task 4"]],
    ]);
    expect(stages[3]?.specs[0]).toMatchObject({ pull: 12, note: "Reviewer asked for tests." });
    // A spec in progress says what it waits for; an approved one comes first.
    expect(stages[0]?.specs.map((spec) => spec.note)).toEqual(["Ready", "Being written"]);

    const tree = elements(
      FactoryDetail({
        open: true,
        factory: { state: "ready", factory },
        tasks: { state: "ready", tasks },
        busy: false,
        error: undefined,
        onSave: vi.fn(),
      }),
    );
    // The stages show as a flowchart.
    const flow = tree.find((node) => node.type === FactoryFlow);
    expect(flow?.props.stages).toEqual(stages);
    const chart = elements(FactoryFlow({ stages, onOpenSpec: vi.fn() }));
    const items = chart.filter((node) => node.type === FactoryStageCard);
    expect(items.map((node) => (node.props.stage as { name: string }).name)).toEqual(
      stages.map((stage) => stage.name),
    );
    // Arrows lead down the pipeline, between six stages, and across to Needs attention from
    // Building, In review and Deploying; Needs attention sits beside those three.
    const arrows = (kind: string) =>
      chart.filter((node) => String(node.props.className).includes(`factory-flow-arrow--${kind}`));
    expect(arrows("down")).toHaveLength(5);
    expect(arrows("across").map((node) => node.props.style)).toEqual([
      { "--flow-row": 5 },
      { "--flow-row": 7 },
      { "--flow-row": 9 },
    ]);
    const attention = chart.find(
      (node) =>
        node.props.className === "factory-flow-cell" &&
        (node.props.children as { props: { stage: FactoryStage } }).props.stage.id ===
          "factory-attention",
    );
    expect(attention?.props.style).toEqual({ "--flow-row": "5 / 10", "--flow-column": 3 });
    // The heading is the stage's name alone; each spec is a collapsed row showing its title.
    const writing = vi.fn();
    const inProgress = elements(
      FactoryStageCard({ stage: stages[0] as FactoryStage, onOpenSpec: writing }),
    );
    expect(inProgress[0]?.props).toMatchObject({ "aria-labelledby": "factory-stage-drafting" });
    expect(inProgress.find((node) => node.type === "h3")?.props.children).toBe("Draft");
    const rows = inProgress.filter((node) => node.type === "details");
    expect(rows.map((node) => node.props.open)).toEqual([undefined, undefined]);
    expect(inProgress.filter((node) => node.type === "summary").map(text)).toEqual([
      "Task 7",
      "Task 6",
    ]);
    // Opened, a row says what the spec waits for and opens it in the spec editor.
    const second = elements(rows[1]?.props.children);
    expect(second.some((node) => text(node) === "Being written")).toBe(true);
    click(button(second, "Open spec"));
    expect(writing).toHaveBeenCalledWith(task(6, "").specId);
    // A row shows the spec's pull request and the Factory's note.
    const onOpenSpec = vi.fn();
    const review = elements(FactoryStageCard({ stage: stages[3] as FactoryStage, onOpenSpec }));
    expect(review.find((node) => node.type === "h3")?.props.children).toBe("In review");
    expect(review.some((node) => text(node) === "Pull request #12")).toBe(true);
    expect(review.some((node) => text(node) === "Reviewer asked for tests.")).toBe(true);
    click(button(review, "Open spec"));
    expect(onOpenSpec).toHaveBeenCalledWith(task(3, "").specId);
    // An empty stage shows only its heading and count.
    const empty = elements(FactoryStageCard({ stage: stages[2] as FactoryStage }));
    expect(empty.some((node) => node.type === "ul")).toBe(false);
    expect(empty.some((node) => text(node) === "No specs in this stage.")).toBe(false);
    // Without the Specs plugin a row cannot open the spec.
    expect(
      button(elements(FactoryStageCard({ stage: stages[3] as FactoryStage })), "Open spec"),
    ).toBeUndefined();
    // Still reading, or a read that failed.
    const reading = elements(
      FactoryDetail({
        open: true,
        factory: { state: "ready", factory },
        tasks: { state: "failed", error: "Could not read the project's tasks. Tasks is off." },
        busy: false,
        error: undefined,
        onSave: vi.fn(),
      }),
    );
    expect(reading.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not read the project's tasks. Tasks is off.",
    );
    expect(reading.some((node) => node.type === FactoryFlow)).toBe(false);
  });

  it("offers Open workflow in every spec row, disabled while it cannot", () => {
    const statuses = [
      "spec",
      "factory-queued",
      "factory-building",
      "factory-review",
      "factory-deploying",
      "factory-attention",
      "done",
    ];
    const id = (n: number) => `00000000-0000-4000-8000-00000000020${n}`;
    const tasks = statuses.map((status, n) => ({
      id: id(n),
      specId: `00000000-0000-4000-8000-00000000030${n}`,
      name: `Task ${n}`,
      status,
      tags: [],
      position: n,
      revision: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    })) as unknown as ProjectTask[];
    // Every task has an item with a workflow, except the one needing attention.
    const factory: Factory = {
      ...on,
      items: tasks.map((entry, n) => ({
        taskId: entry.id,
        specId: entry.specId,
        ...(entry.status === "factory-attention" ? {} : { workflowId: `workflow-${n}` }),
      })),
    };
    const stages = factoryStages(tasks, factory);
    expect(stages.every((stage) => stage.specs.length === 1)).toBe(true);
    const rowsOf = (stage: FactoryStage, props: Record<string, unknown>) =>
      elements(FactoryStageCard({ stage, ...props }))
        .filter((node) => node.type === "details")
        .map((row) => elements(row.props.children));

    // Every row in every stage has the button, with and without Open spec, next to it.
    for (const stage of stages) {
      for (const props of [{ onOpenSpec: vi.fn() }, {}]) {
        for (const row of rowsOf(stage, { ...props, onOpenWorkflow: vi.fn() })) {
          const actions = row.find((node) => node.props.className === "factory-spec-row-actions");
          const inside = elements(actions?.props.children);
          expect(button(inside, "Open workflow"), stage.id).toBeDefined();
          expect(button(inside, "Open spec") !== undefined, stage.id).toBe("onOpenSpec" in props);
        }
      }
    }

    // Without a workflow the button is disabled.
    for (const stageId of ["drafting", "factory-queued", "factory-attention"]) {
      const stage = stages.find((entry) => entry.id === stageId) as FactoryStage;
      const [row] = rowsOf(stage, { onOpenWorkflow: vi.fn() });
      const open = button(row ?? [], "Open workflow");
      expect(open?.props.disabled, stageId).toBe(true);
    }

    // With a workflow it is enabled, with no reason, unless nothing can open it or one is opening.
    const building = stages.find((entry) => entry.id === "factory-building") as FactoryStage;
    const onOpenWorkflow = vi.fn();
    const card = elements(FactoryStageCard({ stage: building, onOpenWorkflow }));
    const details = card.find((node) => node.type === "details");
    const row = elements(details?.props.children);
    const open = button(row, "Open workflow");
    expect(open?.props.disabled).toBe(false);
    const [opening] = rowsOf(building, { onOpenWorkflow, opening: true });
    expect(button(opening ?? [], "Open workflow")?.props.disabled).toBe(true);
    const [unwired] = rowsOf(building, {});
    expect(button(unwired ?? [], "Open workflow")?.props.disabled).toBe(true);

    // Selecting it opens the row's latest workflow without toggling the row.
    const stopPropagation = vi.fn();
    call(open?.props.onClick, { stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(onOpenWorkflow).toHaveBeenCalledExactlyOnceWith("workflow-2");
    expect(details?.props.open).toBeUndefined();
    expect(details?.props.onToggle).toBeUndefined();
    expect(details?.props.onClick).toBeUndefined();

    // The detail page and flowchart pass both props down to every card.
    const chart = elements(FactoryFlow({ stages, onOpenWorkflow, opening: true }));
    const cards = chart.filter((node) => node.type === FactoryStageCard);
    expect(cards).toHaveLength(stages.length);
    for (const each of cards) {
      expect(each.props).toMatchObject({ onOpenWorkflow, opening: true });
    }
    const page = elements(
      FactoryDetail({
        open: true,
        factory: { state: "ready", factory },
        tasks: { state: "ready", tasks },
        busy: false,
        error: undefined,
        onSave: vi.fn(),
        onOpenWorkflow,
        opening: false,
      }),
    );
    expect(page.find((node) => node.type === FactoryFlow)?.props).toMatchObject({
      onOpenWorkflow,
      opening: false,
    });
  });
});

/** The line's gates with Building's system gate every 15 minutes, last pulled at `pulledAt`. */
const buildingGates = (
  pulledAt: string,
  gate: Partial<FactoryLineGate> = {},
): Pick<FactoryLineRead, "settings" | "revision" | "pulledAt"> => ({
  settings: {
    ...FACTORY_LINE_DEFAULTS,
    "factory-building": { ...FACTORY_LINE_DEFAULTS["factory-building"], everyMinutes: 15, ...gate },
  },
  revision: 1,
  pulledAt: { "factory-building": pulledAt },
});

describe("Factory line pulls", () => {
  const started = "2026-12-13T10:00:00.000Z";
  const at = Date.parse(started);
  const gates = buildingGates(started);
  const other = { id: secondId, path: "/code/api", active: true, loaded: true };
  const queuedRow = (projectId: string, title: string, position: number): LineRow => ({
    projectId,
    project: projectId === secondId ? "api" : "app",
    specId: projectId,
    title,
    updatedAt: started,
    task: { position } as ProjectTask,
  });
  const groups = (rows: LineRow[]) => [
    { stage: "factory-queued" as const, name: "Queued", rows },
    { stage: "factory-building" as const, name: "Building", rows: [] },
  ];
  const building = { taskId: projectId, specId: secondId, building: true };

  it("counts down to the soonest pull, or waits while every Factory builds", () => {
    const rows = [queuedRow(projectId, "Later", 2), queuedRow(projectId, "First", 1)];
    const waiting = { ...on, lastStartedAt: started, checkedAt: started };
    const pulls = linePulls(groups(rows), new Map([[projectId, waiting]]), [project, other], gates);
    // First in line comes first; a project with nothing queued has no pull.
    expect(pulls.map((pull) => pull.queued.map((row) => row.title))).toEqual([["First", "Later"]]);
    expect(queuedTimer(pulls, at + 60_000)).toEqual({
      text: "14:00",
      label: "Next pull in 14:00",
    });
    const busy = linePulls(groups(rows), new Map([[projectId, { ...on, items: [building] }]]), [
      project,
    ]);
    expect(queuedTimer(busy, at)).toEqual({
      text: "Waiting",
      label: "Waiting: each Factory builds as many specs as it may at once",
    });
    // Off or closed, it says why nothing is coming.
    const offPulls = linePulls(groups(rows), new Map([[projectId, off]]), [project]);
    expect(queuedTimer(offPulls, at)).toEqual({
      text: "Off",
      label: "Off",
    });
    const closed = linePulls(groups(rows), new Map([[projectId, on]]), [
      { ...project, active: false, loaded: false },
    ]);
    expect(queuedTimer(closed, at)).toEqual({
      text: "Closed",
      label: "Closed",
    });
    // Open with nothing running, a project is not closed: its Factory pulls, and play is on.
    const idle = linePulls(groups(rows), new Map([[projectId, on]]), [
      { ...project, active: false, loaded: true },
    ]);
    expect(idle[0]?.next.kind).toBe("waiting");
    expect(queuedTimer(idle, at)?.text).not.toBe("Closed");
    expect(pullBlocked(idle)).toBeUndefined();
    // A Factory still building comes before one that is off.
    const mixed = linePulls(
      groups([...rows, queuedRow(secondId, "Other", 1)]),
      new Map([
        [projectId, { ...on, items: [building] }],
        [secondId, off],
      ]),
      [project, other],
    );
    expect(queuedTimer(mixed, at)?.text).toBe("Waiting");
    // Nothing until the Factories are read.
    expect(queuedTimer(linePulls(groups(rows), new Map(), [project]), at)).toBeUndefined();
    // Pull now says why it can start nothing.
    expect(pullBlocked([])).toBe("Nothing queued");
    expect(pullBlocked(busy)).toBe("Building");
    expect(pullBlocked(closed)).toBe("Closed");
    expect(pullBlocked(offPulls)).toBe("Off");
    // Building's gate a person's, or Building full: no pull comes, but a person may still pull.
    const manual = linePulls(groups(rows), new Map([[projectId, waiting]]), [project], {
      ...gates,
      settings: buildingGates(started, { control: "human" }).settings,
    });
    expect(queuedTimer(manual, at)?.text).toBe("By hand");
    expect(pullBlocked(manual)).toBeUndefined();
    const [queuedGroup, buildingGroup] = groups(rows);
    const fullGroups = [
      queuedGroup,
      { ...buildingGroup, rows: [queuedRow(secondId, "Building", 1)] },
    ] as LineGroup[];
    const full = linePulls(
      fullGroups,
      new Map([[projectId, waiting]]),
      [project],
      buildingGates(started, { backpressure: true, limit: 1 }),
    );
    expect(queuedTimer(full, at)?.text).toBe("Full");
    expect(pullable(full).map((pull) => pull.projectId)).toEqual([projectId]);
    // Two projects, with the gates not read yet: each pulls at its next check, the sooner first.
    const both = linePulls(
      groups([...rows, queuedRow(secondId, "Other", 1)]),
      new Map([
        [projectId, waiting],
        [secondId, { ...on, checkedAt: started }],
      ]),
      [project, other],
    );
    expect(queuedTimer(both, at + 10_000)?.text).toBe("0:20");
    expect(pullable(both).map((pull) => pull.projectId)).toEqual([projectId, secondId]);
    expect(pullBlocked(both)).toBeUndefined();
    // A Pull now waiting for its check pulls at that check.
    const asked = factoryNextPull({ ...waiting, pullAsked: true }, true);
    expect(asked).toEqual({ kind: "waiting", from: 0, checkedAt: at });
  });

  it("shows Queued's timer at the card's upper right, and nothing while no pull is coming", () => {
    const pulls = linePulls(
      groups([queuedRow(projectId, "First", 1)]),
      new Map([[projectId, { ...on, lastStartedAt: started, checkedAt: started }]]),
      [project],
      gates,
    );
    const tree = elements(harness().render(() => QueuedTimer({ pulls, now: at + 60_000 })));
    expect(tree[0]?.props).toMatchObject({
      role: "timer",
      "aria-live": "off",
      "aria-label": "Next pull in 14:00",
      className: "factory-line-timer",
    });
    expect(text(tree[0])).toBe("14:00");
    harness().unmount();
    expect(elements(harness().render(() => QueuedTimer({ pulls: [], now: at })))).toEqual([]);
  });

  it("pulls now on click, and is off while nothing queued can start", async () => {
    const rows = [queuedRow(projectId, "First", 1)];
    const ready = linePulls(groups(rows), new Map([[projectId, on]]), [project]);
    const onPull = vi.fn(async () => {});
    let tree: Node[] = [];
    const render = (pulls = ready) => {
      tree = elements(harness().render(() => PullNow({ pulls, onPull })));
      return tree;
    };
    render();
    const pull = tree.find((node) => node.props["aria-label"] === "Pull now");
    expect(pull?.props).toMatchObject({ disabled: false, title: "Pull now" });
    click(pull);
    await settle();
    render();
    expect(onPull).toHaveBeenCalledWith(projectId);
    expect(tree.find((node) => node.type === Modal)).toBeUndefined();
    // Nothing queued, or a Factory already building: the button is off.
    harness().unmount();
    expect(render([]).find((node) => node.props["aria-label"] === "Pull now")?.props).toMatchObject(
      { disabled: true, title: "Nothing queued" },
    );
    harness().unmount();
    const busy = linePulls(groups(rows), new Map([[projectId, { ...on, items: [building] }]]), [
      project,
    ]);
    expect(
      render(busy).find((node) => node.props["aria-label"] === "Pull now")?.props.disabled,
    ).toBe(true);
  });

  it("says why when a pull fails", async () => {
    const ready = linePulls(
      groups([queuedRow(projectId, "First", 1)]),
      new Map([[projectId, on]]),
      [project],
    );
    const onPull = vi.fn(async () => {
      throw new Error("This project's queue is empty.");
    });
    let tree = elements(harness().render(() => PullNow({ pulls: ready, onPull })));
    click(tree.find((node) => node.props["aria-label"] === "Pull now"));
    await settle();
    tree = elements(harness().render(() => PullNow({ pulls: ready, onPull })));
    expect(tree.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not pull from the queue. This project's queue is empty.",
    );
  });
});

describe("Factory next pull", () => {
  const started = "2026-12-13T10:00:00.000Z";
  const at = Date.parse(started);
  const gates = buildingGates(started);

  it("counts down to the first check after Building's gate's minutes", () => {
    // Checked 10 s after the gate last pulled, then every 30 s: the first check after 15 minutes
    // is at 15:10.
    const checkedAt = new Date(at + 10_000).toISOString();
    const next = factoryNextPull({ ...on, checkedAt }, true, gates);
    expect(next).toEqual({ kind: "waiting", from: at + 15 * 60_000, checkedAt: at + 10_000 });
    expect(nextPullText(next, at + 60_000)).toBe("Next pull in 14:10.");
    // Once the wait is over, it pulls at the next check.
    expect(nextPullText(next, at + 15 * 60_000 + 5_000)).toBe("Next pull in 0:05.");
    expect(nextPullText(next, at + 15 * 60_000 + 15_000)).toBe("Next pull in 0:25.");
    // A gate that never pulled pulls at the next check, every 30 seconds.
    const fresh = factoryNextPull({ ...on, checkedAt: started }, true, { ...gates, pulledAt: {} });
    expect(fresh).toEqual({ kind: "waiting", from: 0, checkedAt: at });
    expect(nextPullText(fresh, at + 12_000)).toBe("Next pull in 0:18.");
    expect(nextPullText(fresh, at + 75_000)).toBe("Next pull in 0:15.");
    // Before its first check, only the end of the wait is known.
    const unchecked = factoryNextPull(on, true, gates);
    expect(nextPullText(unchecked, at + 60_000)).toBe("Next pull in 14:00.");
    expect(nextPullText(unchecked, at + 15 * 60_000)).toBeUndefined();
    expect(nextPullText(factoryNextPull(on, true), at)).toBeUndefined();
    // A person's gate pulls only on Pull now; a full Building pulls nothing.
    const human = buildingGates(started, { control: "human" });
    expect(nextPullText(factoryNextPull(on, true, human), at)).toBe(
      "Pulls only when you pull now.",
    );
    const full = buildingGates(started, { backpressure: true, limit: 2 });
    expect(nextPullText(factoryNextPull(on, true, full, 2), at)).toBe(
      "Building is at its backpressure limit.",
    );
    expect(factoryNextPull(on, true, full, 1).kind).toBe("waiting");
    expect(countdown(2 * 3_600_000 + 5 * 60_000 + 9_000)).toBe("2:05:09");
    expect(countdown(-5)).toBe("0:00");
  });

  it("says why the Factory pulls nothing: off, project closed, or a build still running", () => {
    expect(nextPullText(factoryNextPull(off, true), at)).toBe("Off");
    expect(nextPullText(factoryNextPull(on, false), at)).toBe("Closed");
    const item = { taskId: projectId, specId: secondId };
    for (const busy of [
      { building: true },
      { stage: "review" as const },
      { stage: "repair" as const },
    ])
      expect(factoryNextPull({ ...on, items: [{ ...item, ...busy }] }, true)).toEqual({
        kind: "busy",
        limit: 1,
      });
    // With Builds at once above one, a build still running leaves room for the next.
    const two = { ...on, settings: { ...on.settings, buildsAtOnce: 2 } };
    expect(factoryNextPull({ ...two, items: [{ ...item, building: true }] }, true).kind).toBe(
      "waiting",
    );
    expect(
      factoryNextPull(
        {
          ...two,
          items: [
            { ...item, building: true },
            { taskId: secondId, specId: projectId, stage: "review" as const },
          ],
        },
        true,
      ),
    ).toEqual({ kind: "busy", limit: 2 });
    // A merge or its checks need no checkout, so they do not hold up the next pull.
    expect(factoryNextPull({ ...on, items: [{ ...item, stage: "merge" }] }, true).kind).toBe(
      "waiting",
    );
    expect(nextPullText({ kind: "busy", limit: 1 }, at)).toBe("Waiting");
  });

  it("shows the next pull as a timer above the tabs", () => {
    const next = factoryNextPull(on, true, gates);
    const tree = elements(harness().render(() => FactoryNextPullTimer({ next, now: at + 60_000 })));
    expect(tree[0]?.props).toMatchObject({ role: "timer", "aria-live": "off" });
    expect(text(tree[0])).toBe("Next pull in 14:00.");
    // A pull whose time is not known yet shows nothing.
    expect(
      elements(
        harness().render(() =>
          FactoryNextPullTimer({ next: { kind: "waiting", from: 0 }, now: at }),
        ),
      ),
    ).toEqual([]);
    const detail = (open: boolean) =>
      elements(
        FactoryDetail({
          open,
          factory: { state: "ready", factory: on },
          tasks: { state: "ready", tasks: [] },
          busy: false,
          error: undefined,
          onSave: vi.fn(),
        }),
      ).find((node) => node.type === FactoryNextPullTimer)?.props.next;
    expect(detail(true)).toEqual({ kind: "waiting", from: 0 });
    expect(detail(false)).toEqual({ kind: "closed" });
  });
});

describe("Factory fields", () => {
  it("names each field, and leaves pull timing and merging to the line's gates", async () => {
    const { FactoryFields } = await import("../src/renderer/plugins/factory/factory-fields.js");
    const { settingsDraft } = await import("../src/renderer/plugins/factory/factory-model.js");
    const draft = settingsDraft(settings);
    const onChange = vi.fn();
    const labels = (
      group: "build" | "review" | "merge",
      problem?: { field: "baseBranch"; message: string },
    ) => elements(FactoryFields({ group, draft, problem, onChange }));
    const build = labels("build", { field: "baseBranch", message: "Enter a branch name." });
    expect(build.find((node) => node.type === "h3")?.props.children).toBe("Build");
    const base = build.find((node) => node.props.labelText === "Base branch");
    expect(base?.props).toMatchObject({ invalid: true, invalidText: "Enter a branch name." });
    for (const node of build.filter((entry) => typeof entry.props.onChange === "function"))
      call(node.props.onChange, { target: { value: "x" } }, { value: "7", checked: true });
    expect(onChange).toHaveBeenCalledWith({ baseBranch: "x" });
    expect(onChange).toHaveBeenCalledWith({ maxAttempts: "7" });
    expect(onChange).toHaveBeenCalledWith({ autoApprove: true });
    const review = labels("review");
    for (const node of review.filter((entry) => typeof entry.props.onChange === "function"))
      call(node.props.onChange, { target: { value: "notes" } }, { value: "2" });
    expect(onChange).toHaveBeenCalledWith({ maxReviews: "2" });
    expect(onChange).toHaveBeenCalledWith({ reviewNotes: "notes" });
    // Building's gate decides when builds start, and Deploying's whether merges wait.
    expect(build.some((node) => node.props.labelText === "Minutes between builds")).toBe(false);
    const merge = labels("merge");
    expect(
      merge.some((node) => node.props.labelText === "Merge pull requests without asking"),
    ).toBe(false);
    expect(merge.find((node) => node.props.labelText === "Merge method")?.props.disabled).toBe(
      undefined,
    );
    // More paths can be named only once those changes are left for a person.
    expect(
      merge.find((node) => node.props.labelText === "More protected paths")?.props.disabled,
    ).toBe(true);
    const held = elements(
      FactoryFields({
        group: "merge",
        draft: { ...draft, holdProtectedPaths: true },
        problem: undefined,
        onChange,
      }),
    );
    expect(
      held.find((node) => node.props.labelText === "More protected paths")?.props.disabled,
    ).toBe(false);
    for (const node of merge.filter((entry) => typeof entry.props.onChange === "function"))
      call(node.props.onChange, { target: { value: "rebase" } }, { checked: false });
    expect(onChange).toHaveBeenCalledWith({ mergeMethod: "rebase" });
    expect(onChange).toHaveBeenCalledWith({ protectedPaths: "rebase" });
    expect(onChange).toHaveBeenCalledWith({ holdProtectedPaths: false });
    expect(onChange).toHaveBeenCalledWith({ requireChecks: false });
    // The wizard names the group in its steps, so the heading stays out.
    expect(
      elements(
        FactoryFields({ group: "merge", draft, problem: undefined, heading: false, onChange }),
      ).some((node) => node.type === "h3"),
    ).toBe(false);
  });
});

describe("New Factory wizard", () => {
  const project = { id: secondId, path: "/code/other", active: false, loaded: false };
  const render = (props: Partial<Parameters<typeof FactoryWizard>[0]> = {}) =>
    elements(
      harness().render(() =>
        FactoryWizard({
          project,
          busy: false,
          error: undefined,
          onCreate: vi.fn(),
          onClose: vi.fn(),
          ...props,
        }),
      ),
    );
  const step = (tree: Node[]) =>
    tree.find((node) => node.props.currentIndex !== undefined)?.props.currentIndex;
  const group = (tree: Node[]) => tree.find((node) => node.props.group)?.props;

  it("walks Project, Build, Review and Merge, then creates the Factory", () => {
    const onCreate = vi.fn();
    const onClose = vi.fn();
    let tree = render({ onCreate, onClose });
    expect(WIZARD_STEPS).toEqual(["Project", "Build", "Review", "Merge"]);
    expect(step(tree)).toBe(0);
    // The project is the one whose Factory button opened the wizard.
    expect(tree.find((node) => node.props.labelText === "Project")?.props).toMatchObject({
      value: "other",
      readOnly: true,
    });
    click(button(footer(tree), "Cancel"));
    expect(onClose).toHaveBeenCalledOnce();
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(step(tree)).toBe(1);
    expect(group(tree)).toMatchObject({ group: "build", heading: false });
    // A Factory whose agents must ask has most of its builds fail.
    expect(tree.some((node) => node.type === PermissionWarning)).toBe(true);
    // A wrong field holds the step until it is right.
    call(group(tree)?.onChange, { maxMinutes: "0", autoApprove: true });
    tree = render({ onCreate, onClose });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(step(tree)).toBe(1);
    expect(group(tree)?.problem).toMatchObject({ field: "maxMinutes" });
    call(group(tree)?.onChange, { maxMinutes: "60" });
    tree = render({ onCreate, onClose });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(group(tree)?.group).toBe("review");
    click(button(footer(tree), "Back"));
    tree = render({ onCreate, onClose });
    expect(step(tree)).toBe(1);
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    // A problem in a later step waits until the person reaches it.
    click(button(footer(tree), "Next"));
    tree = render({ onCreate, onClose });
    expect(group(tree)?.group).toBe("merge");
    click(button(footer(tree), "Create Factory"));
    expect(onCreate).toHaveBeenCalledWith({
      ...settings,
      maxMinutes: 60,
      autoApprove: true,
    });
  });

  it("holds each step until its own fields are right", () => {
    const onCreate = vi.fn();
    const change = (tree: Node[], patch: object) => call(group(tree)?.onChange, patch);
    let tree = render({ onCreate });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    // Wrong Review and Merge fields that the person types on Build wait for their own steps.
    change(tree, {
      autoApprove: true,
      reviewNotes: "n".repeat(2001),
      protectedPaths: "p".repeat(2001),
    });
    tree = render({ onCreate });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    expect(group(tree)).toMatchObject({ group: "review", problem: undefined });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    expect(group(tree)).toMatchObject({
      group: "review",
      problem: { field: "reviewNotes", message: "Use at most 2000 characters." },
    });
    change(tree, { reviewNotes: "" });
    tree = render({ onCreate });
    click(button(footer(tree), "Next"));
    tree = render({ onCreate });
    click(button(footer(tree), "Create Factory"));
    tree = render({ onCreate });
    expect(group(tree)).toMatchObject({ group: "merge", problem: { field: "protectedPaths" } });
    expect(onCreate).not.toHaveBeenCalled();
    change(tree, { protectedPaths: "db/migrations" });
    tree = render({ onCreate });
    click(button(footer(tree), "Create Factory"));
    expect(onCreate).toHaveBeenCalledWith({
      ...settings,
      autoApprove: true,
      protectedPaths: "db/migrations",
    });
  });

  it("shows why creating failed, and waits while busy", () => {
    const tree = render({ error: "Could not create the Factory." });
    expect(tree.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not create the Factory.",
    );
    const busy = render({ busy: true });
    expect(button(footer(busy), "Next")?.props.disabled).toBe(true);
  });
});
