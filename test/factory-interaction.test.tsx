import { Tabs } from "@carbon/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AllFactories,
  type AllProjectTasks,
  FACTORY_CHECK_MS,
  FACTORY_DEFAULT_SETTINGS,
  type Factory,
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
  return { ...actual, ...runtime.current.hooks };
});

import { ErrorNotice } from "../src/renderer/error-notice.js";
import { Modal } from "../src/renderer/modal.js";
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import {
  FactoryDetail,
  type FactoryDetailTab,
  FactoryFlow,
  FactoryNextPullTimer,
  FactoryStageCard,
  type FactoryTasksRead,
} from "../src/renderer/plugins/factory/factory-detail.js";
import { PermissionWarning } from "../src/renderer/plugins/factory/factory-fields.js";
import {
  FACTORY_SETTING_HELP,
  FACTORY_STAGES,
  FactoryHelp,
} from "../src/renderer/plugins/factory/factory-help.js";
import { factoryLine } from "../src/renderer/plugins/factory/factory-line.js";
import {
  FactoryLine,
  FactoryLineStage,
} from "../src/renderer/plugins/factory/factory-line-view.js";
import {
  countdown,
  type FactoryCard,
  type FactoryStage,
  factoryNextPull,
  factoryStages,
  nextPullText,
  OPEN_WORKFLOW_UNAVAILABLE,
} from "../src/renderer/plugins/factory/factory-model.js";
import {
  FactoryCardView,
  FactoryPage,
  type FactoryView,
} from "../src/renderer/plugins/factory/factory-page.js";
import {
  type FactoryRead,
  FactorySettingsForm,
} from "../src/renderer/plugins/factory/factory-settings.js";
import { FactoryWizard, WIZARD_STEPS } from "../src/renderer/plugins/factory/factory-wizard.js";
import type { ShownSnapshot } from "../src/renderer/shown-view.js";
import { elements } from "./support/hook-harness.js";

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

const projectId = "01900000-0000-4000-8000-000000000010";
const secondId = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const settings = FACTORY_DEFAULT_SETTINGS;
const off: Factory = { enabled: false, revision: 0, settings, items: [] };
const on: Factory = { enabled: true, revision: 1, settings, items: [] };
const listed: AllFactories = {
  factories: [{ projectId, enabled: true, counts: [0, 0, 0, 0, 2] }],
};

function setup(result: Partial<FactoryApi> = {}, open = true) {
  const api = {
    get: vi.fn(async () => on),
    listAll: vi.fn(async (): Promise<AllFactories> => listed),
    setEnabled: vi.fn(async () => on),
    saveSettings: vi.fn(async () => on),
    queue: vi.fn(),
    tasks: vi.fn(async (): Promise<{ tasks: ProjectTask[] }> => ({ tasks: [] })),
    allTasks: vi.fn(async (): Promise<AllProjectTasks> => ({ boards: [], omitted: 0 })),
    readWorkflow: vi.fn(async (): Promise<WorkflowRead | null> => null),
    ...result,
  };
  // Each test project uses one ID for the database and the window, to keep fixtures short.
  const loaded = open
    ? [
        { id: projectId, path: "/code/app", active: true },
        { id: secondId, path: "/code/other", active: false },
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
  const onOpenSpec = vi.fn();
  const onOpenWorkflow = vi.fn();
  let tree: Node[] = [];
  // Whether the Factory page is in front, and its tab, which the app holds.
  let active = true;
  // The tab another page asked for: the app keeps Templates and Schedules, never Line or Factories.
  let view: FactoryView | undefined;
  const onView = vi.fn((next: FactoryView) => {
    view = next === "templates" || next === "schedules" ? next : undefined;
  });
  const render = () => {
    tree = elements(
      harness().render(() =>
        FactoryPage({
          api: api as FactoryApi,
          snapshot,
          onOpenProject,
          onOpenSpec,
          onOpenWorkflow,
          active,
          view,
          onView,
          templates: "Workflows page",
          schedules: "Scheduled Jobs page",
        }),
      ),
    );
    return tree;
  };
  /** Puts another page in front, or the Factory page back in front. */
  const show = async (front: boolean) => {
    active = front;
    render();
    await settle();
    return render();
  };
  const load = async () => {
    render();
    await settle();
    return render();
  };
  const props = <T,>(type: unknown) =>
    tree.find((node) => node.type === type)?.props as T | undefined;
  const cards = () =>
    tree
      .filter((node) => node.type === FactoryCardView)
      .map((node) => node.props.card as FactoryCard);
  const detail = () =>
    props<{
      card: FactoryCard;
      factory: FactoryRead;
      tasks: FactoryTasksRead;
      tab: FactoryDetailTab;
      busy: boolean;
      error: string | undefined;
      onTab(tab: FactoryDetailTab): void;
      onSave(settings: FactorySettings, enabled: boolean): void;
      onOpenSpec?(specId: string): void;
      onOpenWorkflow?(workflowId: string): void;
      opening?: boolean;
      workflowError?: string;
      open: boolean;
    }>(FactoryDetail);
  const wizard = () =>
    props<{
      candidates: { id: string }[];
      error: string | undefined;
      onCreate(projectId: string, settings: FactorySettings): void;
      onClose(): void;
    }>(FactoryWizard);
  /** Opens a card's detail page, by its gear (the Settings tab) or by the card (Specs). */
  const openCard = async (id = projectId, by: "onSettings" | "onOpen" = "onSettings") => {
    const card = tree.find(
      (node) => node.type === FactoryCardView && (node.props.card as FactoryCard).id === id,
    );
    call(card?.props[by], card?.props.card as FactoryCard);
    render();
    await settle();
    return render();
  };
  const openSettings = (id = projectId) => openCard(id, "onSettings");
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
    onView,
    /** Another page asks for a Factory tab, or none. */
    ask: (next: FactoryView | undefined) => {
      view = next;
    },
    onOpenProject,
    onOpenSpec,
    onOpenWorkflow,
    raise,
    render,
    load,
    show,
    cards,
    detail,
    wizard,
    openCard,
    openSettings,
  };
}

describe("Factory page", () => {
  it("asks for a project when none is open", () => {
    const page = setup({}, false);
    click(button(page.render(), "Open Project"));
    expect(page.onOpenProject).toHaveBeenCalledOnce();
  });

  it("shows a card for every project with a Factory", async () => {
    const page = setup();
    expect(page.render().some((node) => text(node) === "Reading every project's Factory…")).toBe(
      true,
    );
    expect(button(page.render(), "New Factory")?.props.disabled).toBe(true);
    await page.load();
    expect(page.api.listAll).toHaveBeenCalledWith({ databaseEpoch: 3 });
    expect(page.cards()).toEqual([
      { id: projectId, name: "app", path: "/code/app", enabled: true, attention: 2 },
    ]);
  });

  it("says when there are no Factories, and why they could not be read", async () => {
    const empty = setup({ listAll: vi.fn(async () => ({ factories: [] })) });
    expect((await empty.load()).some((node) => text(node) === "No Factories yet.")).toBe(true);
    harness().unmount();
    const failing = setup({
      listAll: vi.fn(async () => Promise.reject(new Error("No database."))),
    });
    const tree = await failing.load();
    expect(tree.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not read every project's Factory. No database.",
    );
  });

  it("reads a Factory when its gear opens the Settings tab, and saves at that revision", async () => {
    const saved: Factory = { ...on, revision: 2 };
    const page = setup({ saveSettings: vi.fn(async () => saved) });
    await page.load();
    page.cards();
    const card = page.cards()[0];
    if (!card) throw new Error("No card");
    call(page.render().find((node) => node.type === FactoryCardView)?.props.onSettings, card);
    expect(page.render() && page.detail()?.factory).toEqual({ state: "loading" });
    expect(page.detail()?.tab).toBe("settings");
    await settle();
    page.render();
    expect(page.api.get).toHaveBeenCalledWith({ projectId, databaseEpoch: 3 });
    expect(page.detail()).toMatchObject({
      card: { name: "app" },
      factory: { state: "ready", factory: on },
    });
    page.detail()?.onSave({ ...settings, everyMinutes: 30 }, true);
    page.render();
    expect(page.detail()?.busy).toBe(true);
    await settle();
    page.render();
    expect(page.api.saveSettings).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      settings: { ...settings, everyMinutes: 30 },
      revision: 1,
    });
    // The switch did not change, so the page sends nothing else. It stays open with what was
    // saved, and the cards read again.
    expect(page.api.setEnabled).not.toHaveBeenCalled();
    expect(page.detail()).toMatchObject({
      factory: { state: "ready", factory: saved },
      busy: false,
    });
    expect(page.api.listAll).toHaveBeenCalledTimes(2);
  });

  it("opens a Factory's detail page from its card on the Specs tab, with its tasks", async () => {
    const board = { tasks: [] };
    const page = setup({ tasks: vi.fn(async () => board) });
    await page.load();
    expect(page.detail()).toBeUndefined();
    await page.openCard(projectId, "onOpen");
    expect(page.api.tasks).toHaveBeenCalledWith({ projectId, databaseEpoch: 3 });
    expect(page.detail()).toMatchObject({
      card: { id: projectId, name: "app" },
      // The project is open, so the Factory can pull from its queue.
      open: true,
      tab: "specs",
      factory: { state: "ready", factory: on },
      tasks: { state: "ready", tasks: [] },
    });
    page.detail()?.onTab("settings");
    page.render();
    expect(page.detail()?.tab).toBe("settings");
    // A spec opens on the Specs page in this Factory's project.
    page.detail()?.onOpenSpec?.("spec-1");
    expect(page.onOpenSpec).toHaveBeenCalledWith(projectId, "spec-1");
  });

  it("reads a Factory again after one check while it has not checked its queues", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const checked = { ...on, checkedAt: "2026-12-13T10:00:00.000Z" };
      const get = vi.fn(async (): Promise<Factory> => on);
      const page = setup({ get });
      await page.load();
      await page.openCard(projectId, "onOpen");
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
    const page = setup({ tasks: vi.fn(async () => Promise.reject(new Error("Tasks is off."))) });
    await page.load();
    await page.openCard(projectId, "onOpen");
    expect(page.detail()?.tasks).toEqual({
      state: "failed",
      error: "Could not read the project's tasks. Tasks is off.",
    });
  });

  it("turns a Factory off after saving its settings, and keeps what it saved if that fails", async () => {
    const saved: Factory = { ...on, revision: 2 };
    const page = setup({
      saveSettings: vi.fn(async () => saved),
      setEnabled: vi.fn(async () => Promise.reject(new Error("A build is running."))),
    });
    await page.load();
    await page.openSettings();
    page.detail()?.onSave(settings, false);
    await settle();
    page.render();
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      enabled: false,
      revision: 2,
    });
    expect(page.detail()).toMatchObject({
      error: "Could not turn the Factory off. A build is running.",
      factory: { state: "ready", factory: saved },
      busy: false,
    });
    // Leaving the page closes the Factory, so coming back shows the cards.
    await page.show(false);
    expect(page.detail()).toBeUndefined();
    await page.show(true);
    expect(page.detail()).toBeUndefined();
    expect(page.cards()).toHaveLength(1);
  });

  it("turns a Factory on after saving, and shows it on", async () => {
    const page = setup({ get: vi.fn(async () => off), saveSettings: vi.fn(async () => off) });
    await page.load();
    await page.openSettings();
    page.detail()?.onSave(settings, true);
    await settle();
    page.render();
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      projectId,
      databaseEpoch: 3,
      enabled: true,
      revision: 0,
    });
    expect(page.detail()).toMatchObject({
      factory: { state: "ready", factory: on },
      error: undefined,
    });
  });

  it("says why a Factory could not be read or saved", async () => {
    const unread = setup({ get: vi.fn(async () => Promise.reject(new Error("No database."))) });
    await unread.load();
    await unread.openSettings();
    expect(unread.detail()?.factory).toEqual({
      state: "failed",
      error: "Could not read the Factory. No database.",
    });
    // Saving needs a Factory that the page read.
    unread.detail()?.onSave(settings, true);
    expect(unread.api.saveSettings).not.toHaveBeenCalled();
    harness().unmount();

    const unsaved = setup({
      saveSettings: vi.fn(async () => Promise.reject(new Error("The Factory changed."))),
    });
    await unsaved.load();
    await unsaved.openSettings();
    unsaved.detail()?.onSave(settings, true);
    await settle();
    unsaved.render();
    expect(unsaved.detail()?.error).toBe("Could not save the settings. The Factory changed.");
  });

  it("creates a Factory with New Factory: settings first, then on", async () => {
    const saved: Factory = { ...off, revision: 4 };
    const page = setup({ get: vi.fn(async () => off), saveSettings: vi.fn(async () => saved) });
    await page.load();
    click(button(page.render(), "New Factory"));
    page.render();
    expect(page.wizard()?.candidates.map((project) => project.id)).toEqual([secondId]);
    page.wizard()?.onCreate(secondId, { ...settings, autoApprove: true });
    await settle();
    page.render();
    expect(page.api.get).toHaveBeenCalledWith({ projectId: secondId, databaseEpoch: 3 });
    expect(page.api.saveSettings).toHaveBeenCalledWith({
      projectId: secondId,
      databaseEpoch: 3,
      settings: { ...settings, autoApprove: true },
      revision: 0,
    });
    expect(page.api.setEnabled).toHaveBeenCalledWith({
      projectId: secondId,
      databaseEpoch: 3,
      enabled: true,
      revision: 4,
    });
    expect(page.wizard()).toBeUndefined();
    expect(page.api.listAll).toHaveBeenCalledTimes(2);
  });

  it("says why New Factory could not create the Factory", async () => {
    const page = setup({
      setEnabled: vi.fn(async () => Promise.reject(new Error("Delete 2 columns first."))),
    });
    await page.load();
    click(button(page.render(), "New Factory"));
    page.render();
    page.wizard()?.onCreate(secondId, settings);
    await settle();
    page.render();
    expect(page.wizard()?.error).toBe("Could not create the Factory. Delete 2 columns first.");
    page.wizard()?.onClose();
    page.render();
    expect(page.wizard()).toBeUndefined();
  });
});

describe("Factory tabs", () => {
  type TabsProps = { selectedIndex: number; onChange(state: { selectedIndex: number }): void };
  const tabs = (tree: Node[]) => tree.find((node) => node.type === Tabs)?.props as TabsProps;

  it("opens on Line, remembers Line or Factories, and follows Templates and Schedules", async () => {
    const page = setup();
    expect(tabs(await page.load()).selectedIndex).toBe(0);
    tabs(page.render()).onChange({ selectedIndex: 3 });
    expect(page.onView).toHaveBeenLastCalledWith("factories");
    expect(tabs(page.render()).selectedIndex).toBe(3);
    // Schedules is the Scheduled Jobs page, so the app holds it, and Factories comes back after.
    tabs(page.render()).onChange({ selectedIndex: 2 });
    expect(page.onView).toHaveBeenLastCalledWith("schedules");
    expect(tabs(page.render()).selectedIndex).toBe(2);
    page.ask(undefined);
    expect(tabs(page.render()).selectedIndex).toBe(3);
    page.ask("templates");
    expect(tabs(page.render()).selectedIndex).toBe(1);
  });
});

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
    { id: projectId, path: "/code/app", active: true },
    { id: secondId, path: "/code/other", active: false },
  ];

  it("groups every known project's specs by stage in line order, newest first", () => {
    const groups = factoryLine(boards, projects);
    expect(groups.map((group) => group.name)).toEqual(["Draft", "Building"]);
    expect(groups[1]?.rows.map((row) => [row.title, row.project])).toEqual([
      ["Login", "other"],
      ["Inbox", "app"],
    ]);
    expect(factoryLine(boards, projects, "spec").map((group) => group.name)).toEqual(["Draft"]);
    expect(factoryLine(boards, projects, "done")).toEqual([]);
  });

  it("opens on the line, opens a spec from it, and filters it by stage", async () => {
    const page = setup({ allTasks: vi.fn(async () => boards) });
    const tree = await page.load();
    expect(page.api.allTasks).toHaveBeenCalledWith({ databaseEpoch: 3 });
    const line = () =>
      page.render().find((node) => node.type === FactoryLine)?.props as {
        read: { state: string; groups?: { name: string }[] };
        onFilter(filter: string): void;
        onOpenSpec(projectId: string, specId: string): void;
      };
    expect(tree.some((node) => node.type === FactoryLine)).toBe(true);
    expect(line().read.groups?.map((group) => group.name)).toEqual(["Draft", "Building"]);
    line().onOpenSpec(projectId, "Inbox-spec");
    expect(page.onOpenSpec).toHaveBeenCalledWith(projectId, "Inbox-spec");
    line().onFilter("factory-building");
    expect(line().read.groups?.map((group) => group.name)).toEqual(["Building"]);
  });

  it("says why the line could not be read", async () => {
    const page = setup({ allTasks: vi.fn(async () => Promise.reject(new Error("No database."))) });
    await page.load();
    const read = page.render().find((node) => node.type === FactoryLine)?.props.read;
    expect(read).toEqual({
      state: "failed",
      error: "Could not read every project's specs. No database.",
    });
  });

  it("renders each stage as a table whose titles open the spec, and says when a stage is empty", () => {
    const onOpenSpec = vi.fn();
    const groups = factoryLine(boards, projects);
    const shown = elements(
      harness().render(() =>
        FactoryLine({
          read: { state: "ready", groups },
          filter: "all",
          onFilter: vi.fn(),
          onOpenSpec,
        }),
      ),
    );
    expect(
      shown.filter((node) => node.type === FactoryLineStage).map((node) => node.props.group),
    ).toEqual(groups);
    harness().unmount();
    const stage = elements(
      harness().render(() => FactoryLineStage({ group: groups[1] as never, onOpenSpec })),
    );
    expect(stage.filter((node) => node.type === "h2").map(text)).toEqual(["Building"]);
    click(button(stage, "Login"));
    expect(onOpenSpec).toHaveBeenCalledWith(secondId, "Login-spec");
    harness().unmount();
    const empty = elements(
      harness().render(() =>
        FactoryLine({
          read: { state: "ready", groups: [] },
          filter: "done",
          onFilter: vi.fn(),
          onOpenSpec,
        }),
      ),
    );
    expect(empty.some((node) => text(node) === "No specs in Done.")).toBe(true);
  });
});

describe("Open Workflow on the Factory page", () => {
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
  const openButtons = (page: ReturnType<typeof setup>) => {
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
      .filter((node) => text(node) === "Open Workflow" && "onClick" in node.props);
  };
  const notice = (page: ReturnType<typeof setup>) =>
    elements(FactoryDetail(page.detail() as Parameters<typeof FactoryDetail>[0])).find(
      (node) => node.type === ErrorNotice,
    )?.props.message;
  const opened = async (result: Partial<FactoryApi>) => {
    const page = setup({
      get: vi.fn(async () => building),
      tasks: vi.fn(async () => ({ tasks: [task("factory-building")] })),
      ...result,
    });
    await page.load();
    await page.openCard(projectId, "onOpen");
    return page;
  };
  const select = async (page: ReturnType<typeof setup>) => {
    const [open] = openButtons(page);
    expect(open?.props.disabled).toBe(false);
    call(open?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    await settle();
    page.render();
  };
  const readOnly = (api: ReturnType<typeof setup>["api"]) => {
    for (const name of ["setEnabled", "saveSettings", "queue"] as const)
      expect(api[name], name).not.toHaveBeenCalled();
  };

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
    expect(missing.detail()?.card.id).toBe(projectId);
    readOnly(missing.api);
    // Changing tabs clears it.
    missing.detail()?.onTab("settings");
    missing.render();
    expect(missing.detail()?.workflowError).toBeUndefined();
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
    await page.show(false);
    expect(page.detail()).toBeUndefined();
    pending[0]?.(record);
    await settle();
    expect(page.onOpenWorkflow).not.toHaveBeenCalled();

    // A missing record after it closed shows nothing when it opens again.
    await page.show(true);
    await page.openCard(projectId, "onOpen");
    call(openButtons(page)[0]?.props.onClick, { stopPropagation: vi.fn() });
    page.render();
    await page.show(false);
    await page.show(true);
    await page.openCard(projectId, "onOpen");
    // The check still running from the last visit does not hold this visit's buttons.
    expect(page.detail()?.opening).toBe(false);
    expect(openButtons(page)[0]?.props.disabled).toBe(false);
    pending[1]?.(null);
    await settle();
    page.render();
    expect(page.detail()?.workflowError).toBeUndefined();
    expect(page.detail()?.opening).toBe(false);

    // An error from this visit clears when the Factory closes and opens again.
    call(openButtons(page)[0]?.props.onClick, { stopPropagation: vi.fn() });
    pending[2]?.(null);
    await settle();
    page.render();
    expect(page.detail()?.workflowError).toBeTruthy();
    await page.show(false);
    await page.show(true);
    await page.openCard(projectId, "onOpen");
    expect(page.detail()?.workflowError).toBeUndefined();
    expect(page.onOpenWorkflow).not.toHaveBeenCalled();
    expect(readWorkflow).toHaveBeenCalledTimes(3);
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
    // Only reads ran: the overview, the Factory, its tasks and the workflow.
    const called = Object.entries(page.api)
      .filter(([, fn]) => (fn as { mock: { calls: unknown[] } }).mock.calls.length > 0)
      .map(([name]) => name)
      .sort();
    expect(called).toEqual(["allTasks", "get", "listAll", "readWorkflow", "tasks"]);
  });
});

describe("Factory card", () => {
  const card: FactoryCard = {
    id: projectId,
    name: "app",
    path: "/code/app",
    enabled: true,
    attention: 0,
  };

  it("opens its Factory from the card or its name, with a green check while on and a gear for settings", () => {
    const onSettings = vi.fn();
    const onOpen = vi.fn();
    const event = { stopPropagation: vi.fn() };
    const tree = elements(FactoryCardView({ card, onOpen, onSettings }));
    expect(tree.find((node) => node.type === "h2")?.props.title).toBe("/code/app");
    // The name is the card's keyboard stop, and a click anywhere on the card opens it too.
    const name = tree.find((node) => node.props.className === "factory-card-open");
    expect(text(name)).toBe("app");
    call(name?.props.onClick, event);
    call(tree.find((node) => node.props.className === "factory-card")?.props.onClick);
    expect(onOpen.mock.calls).toEqual([[card], [card]]);
    // The gear opens the settings without also opening the card.
    call(tree.find((node) => node.props.label === "app settings")?.props.onClick, event);
    expect(onSettings).toHaveBeenCalledWith(card);
    expect(event.stopPropagation).toHaveBeenCalledTimes(2);
    // No On or Off tag: a Factory that is on has a check named for screen readers.
    const check = (nodes: typeof tree) =>
      nodes.filter((node) => node.props.className === "factory-card-on");
    expect(check(tree)).toHaveLength(1);
    expect(check(tree)[0]?.props).toMatchObject({
      name: "checkmark",
      role: "img",
      "aria-label": "Factory on",
    });
    expect(tree.filter((node) => node.props.type && node.props.size === "sm")).toEqual([]);
    const busy = elements(
      FactoryCardView({ card: { ...card, enabled: false, attention: 3 }, onOpen, onSettings }),
    );
    expect(check(busy)).toEqual([]);
    expect(busy.filter((node) => node.props.type && node.props.size === "sm").map(text)).toEqual([
      "3 Needs attention",
    ]);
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

  it("shows reading, failure and the form on the Settings tab, with Save only for a read Factory", () => {
    const card: FactoryCard = {
      id: projectId,
      name: "app",
      path: "/code/app",
      enabled: true,
      attention: 0,
    };
    const onTab = vi.fn();
    const page = (
      factory: FactoryRead,
      options: { error?: string; busy?: boolean; tasks?: FactoryTasksRead } = {},
    ) =>
      elements(
        FactoryDetail({
          card,
          open: true,
          factory,
          tasks: options.tasks ?? { state: "ready", tasks: [] },
          tab: "settings",
          busy: options.busy ?? false,
          error: options.error,
          onTab,
          onSave: vi.fn(),
        }),
      );
    const loading = page({ state: "loading" });
    // The page is titled with the Factory's name, with Specs and Settings tabs.
    expect(loading.find((node) => node.props.page === "factory")?.props.children).toBe("app");
    expect(
      loading
        .filter((node) => (node.type as { displayName?: string }).displayName === "Tab")
        .map(text),
    ).toEqual(["Specs", "Settings"]);
    expect(loading.some((node) => text(node) === "Reading the Factory…")).toBe(true);
    expect(button(loading, "Save")).toBeUndefined();
    // No link back to the cards: leaving the page closes the Factory.
    expect(button(loading, "Factories")).toBeUndefined();
    const tabs = loading.find((node) => typeof node.props.selectedIndex === "number");
    expect(tabs?.props.selectedIndex).toBe(1);
    call(tabs?.props.onChange, { selectedIndex: 0 });
    expect(onTab).toHaveBeenCalledWith("specs");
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

  it("lists every stage on the Specs tab, each spec opening on the Specs page", () => {
    const card: FactoryCard = {
      id: projectId,
      name: "app",
      path: "/code/app",
      enabled: true,
      attention: 0,
    };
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
    expect(stages[0]?.specs.map((spec) => spec.note)).toEqual([
      "Every step is approved. Add it to the Factory queue from its spec.",
      "Its steps are still being written or approved.",
    ]);

    const tree = elements(
      FactoryDetail({
        card,
        open: true,
        factory: { state: "ready", factory },
        tasks: { state: "ready", tasks },
        tab: "specs",
        busy: false,
        error: undefined,
        onTab: vi.fn(),
        onSave: vi.fn(),
      }),
    );
    // The Specs tab shows the stages as a flowchart.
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
    expect(inProgress.some((node) => text(node) === "2 specs")).toBe(true);
    const rows = inProgress.filter((node) => node.type === "details");
    expect(rows.map((node) => node.props.open)).toEqual([undefined, undefined]);
    expect(inProgress.filter((node) => node.type === "summary").map(text)).toEqual([
      "Task 7",
      "Task 6",
    ]);
    // Opened, a row says what the spec waits for and opens it in the spec editor.
    const second = elements(rows[1]?.props.children);
    expect(
      second.some((node) => text(node) === "Its steps are still being written or approved."),
    ).toBe(true);
    click(button(second, "Open spec"));
    expect(writing).toHaveBeenCalledWith(task(6, "").specId);
    // A row shows the spec's pull request and the Factory's note.
    const onOpenSpec = vi.fn();
    const review = elements(FactoryStageCard({ stage: stages[3] as FactoryStage, onOpenSpec }));
    expect(review.find((node) => node.type === "h3")?.props.children).toBe("In review");
    expect(review.some((node) => text(node) === "1 spec")).toBe(true);
    expect(review.some((node) => text(node) === "Pull request #12")).toBe(true);
    expect(review.some((node) => text(node) === "Reviewer asked for tests.")).toBe(true);
    click(button(review, "Open spec"));
    expect(onOpenSpec).toHaveBeenCalledWith(task(3, "").specId);
    // An empty stage shows only its heading and count.
    const empty = elements(FactoryStageCard({ stage: stages[2] as FactoryStage }));
    expect(empty.some((node) => text(node) === "0 specs")).toBe(true);
    expect(empty.some((node) => node.type === "ul")).toBe(false);
    expect(empty.some((node) => text(node) === "No specs in this stage.")).toBe(false);
    // Without the Specs plugin a row cannot open the spec.
    expect(
      button(elements(FactoryStageCard({ stage: stages[3] as FactoryStage })), "Open spec"),
    ).toBeUndefined();
    // Still reading, or a read that failed.
    const reading = elements(
      FactoryDetail({
        card,
        open: true,
        factory: { state: "ready", factory },
        tasks: { state: "failed", error: "Could not read the project's tasks. Tasks is off." },
        tab: "specs",
        busy: false,
        error: undefined,
        onTab: vi.fn(),
        onSave: vi.fn(),
      }),
    );
    expect(reading.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not read the project's tasks. Tasks is off.",
    );
    expect(reading.some((node) => node.type === FactoryFlow)).toBe(false);
  });

  it("offers Open Workflow in every spec row, saying why while it cannot", () => {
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
          expect(button(inside, "Open Workflow"), stage.id).toBeDefined();
          expect(button(inside, "Open spec") !== undefined, stage.id).toBe("onOpenSpec" in props);
        }
      }
    }

    // Without a workflow the button is disabled and described by the reason beside it.
    for (const stageId of ["drafting", "factory-queued", "factory-attention"]) {
      const stage = stages.find((entry) => entry.id === stageId) as FactoryStage;
      const [row] = rowsOf(stage, { onOpenWorkflow: vi.fn() });
      const open = button(row ?? [], "Open Workflow");
      expect(open?.props.disabled, stageId).toBe(true);
      const reason = row?.find((node) => text(node) === OPEN_WORKFLOW_UNAVAILABLE);
      expect(reason?.props.className).toBe("factory-stage-spec-meta");
      expect(reason?.props.id).toBeTruthy();
      expect(open?.props["aria-describedby"]).toBe(reason?.props.id);
    }

    // With a workflow it is enabled, with no reason, unless nothing can open it or one is opening.
    const building = stages.find((entry) => entry.id === "factory-building") as FactoryStage;
    const onOpenWorkflow = vi.fn();
    const card = elements(FactoryStageCard({ stage: building, onOpenWorkflow }));
    const details = card.find((node) => node.type === "details");
    const row = elements(details?.props.children);
    const open = button(row, "Open Workflow");
    expect(open?.props.disabled).toBe(false);
    expect(open?.props["aria-describedby"]).toBeUndefined();
    expect(row.some((node) => text(node) === OPEN_WORKFLOW_UNAVAILABLE)).toBe(false);
    const [opening] = rowsOf(building, { onOpenWorkflow, opening: true });
    expect(button(opening ?? [], "Open Workflow")?.props.disabled).toBe(true);
    const [unwired] = rowsOf(building, {});
    expect(button(unwired ?? [], "Open Workflow")?.props.disabled).toBe(true);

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
        card: { id: projectId, name: "app", path: "/code/app", enabled: true, attention: 0 },
        open: true,
        factory: { state: "ready", factory },
        tasks: { state: "ready", tasks },
        tab: "specs",
        busy: false,
        error: undefined,
        onTab: vi.fn(),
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

describe("Factory next pull", () => {
  const started = "2026-12-13T10:00:00.000Z";
  const at = Date.parse(started);

  it("counts down to the first check after the minutes between builds", () => {
    // Checked 10 s after the build started, then every 30 s: the first check after 15 minutes is
    // at 15:10.
    const checkedAt = new Date(at + 10_000).toISOString();
    const next = factoryNextPull({ ...on, lastStartedAt: started, checkedAt }, true);
    expect(next).toEqual({ kind: "waiting", from: at + 15 * 60_000, checkedAt: at + 10_000 });
    expect(nextPullText(next, at + 60_000)).toBe("Next pull in 14:10.");
    // Once the wait is over, it pulls at the next check.
    expect(nextPullText(next, at + 15 * 60_000 + 5_000)).toBe("Next pull in 0:05.");
    expect(nextPullText(next, at + 15 * 60_000 + 15_000)).toBe("Next pull in 0:25.");
    // A Factory that never built pulls at its next check, every 30 seconds.
    const fresh = factoryNextPull({ ...on, checkedAt: started }, true);
    expect(fresh).toEqual({ kind: "waiting", from: 0, checkedAt: at });
    expect(nextPullText(fresh, at + 12_000)).toBe("Next pull in 0:18.");
    expect(nextPullText(fresh, at + 75_000)).toBe("Next pull in 0:15.");
    // Before its first check, only the end of the wait is known.
    const unchecked = factoryNextPull({ ...on, lastStartedAt: started }, true);
    expect(nextPullText(unchecked, at + 60_000)).toBe("Next pull in 14:00.");
    expect(nextPullText(unchecked, at + 15 * 60_000)).toBeUndefined();
    expect(nextPullText(factoryNextPull(on, true), at)).toBeUndefined();
    expect(countdown(2 * 3_600_000 + 5 * 60_000 + 9_000)).toBe("2:05:09");
    expect(countdown(-5)).toBe("0:00");
  });

  it("says why the Factory pulls nothing: off, project closed, or a build still running", () => {
    expect(nextPullText(factoryNextPull(off, true), at)).toBe(
      "The Factory is off, so it pulls nothing from its queue.",
    );
    expect(nextPullText(factoryNextPull(on, false), at)).toBe(
      "Open this project for the Factory to pull from its queue.",
    );
    const item = { taskId: projectId, specId: secondId };
    for (const busy of [
      { building: true },
      { stage: "review" as const },
      { stage: "repair" as const },
    ])
      expect(factoryNextPull({ ...on, items: [{ ...item, ...busy }] }, true)).toEqual({
        kind: "busy",
      });
    // A merge or its checks need no checkout, so they do not hold up the next pull.
    expect(factoryNextPull({ ...on, items: [{ ...item, stage: "merge" }] }, true).kind).toBe(
      "waiting",
    );
    expect(nextPullText({ kind: "busy" }, at)).toBe(
      "The next pull waits until the current build and its review finish.",
    );
  });

  it("shows the next pull as a timer above the tabs", () => {
    const next = factoryNextPull({ ...on, lastStartedAt: started }, true);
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
    const card: FactoryCard = {
      id: projectId,
      name: "app",
      path: "/code/app",
      enabled: true,
      attention: 0,
    };
    const detail = (open: boolean) =>
      elements(
        FactoryDetail({
          card,
          open,
          factory: { state: "ready", factory: on },
          tasks: { state: "ready", tasks: [] },
          tab: "specs",
          busy: false,
          error: undefined,
          onTab: vi.fn(),
          onSave: vi.fn(),
        }),
      ).find((node) => node.type === FactoryNextPullTimer)?.props.next;
    expect(detail(true)).toEqual({ kind: "waiting", from: 0 });
    expect(detail(false)).toEqual({ kind: "closed" });
  });
});

describe("Factory fields", () => {
  it("names each field and disables merge choices until merging is on", async () => {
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
    const merge = labels("merge");
    expect(merge.find((node) => node.props.labelText === "Merge method")?.props.disabled).toBe(
      true,
    );
    expect(
      merge.find((node) => node.props.labelText === "Paths a person must merge")?.props.disabled,
    ).toBe(true);
    for (const node of merge.filter((entry) => typeof entry.props.onChange === "function"))
      call(node.props.onChange, { target: { value: "rebase" } }, { checked: false });
    expect(onChange).toHaveBeenCalledWith({ autoMerge: false });
    expect(onChange).toHaveBeenCalledWith({ mergeMethod: "rebase" });
    expect(onChange).toHaveBeenCalledWith({ protectedPaths: "rebase" });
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
  const candidates = [{ id: secondId, path: "/code/other", active: false }];
  const render = (props: Partial<Parameters<typeof FactoryWizard>[0]> = {}) =>
    elements(
      harness().render(() =>
        FactoryWizard({
          candidates,
          busy: false,
          error: undefined,
          onCreate: vi.fn(),
          onOpenProject: vi.fn(),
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
    expect(tree.find((node) => node.props.labelText === "Project")?.props.value).toBe(secondId);
    click(button(footer(tree), "Cancel"));
    expect(onClose).toHaveBeenCalledOnce();
    call(tree.find((node) => node.props.labelText === "Project")?.props.onChange, {
      target: { value: secondId },
    });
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
    expect(onCreate).toHaveBeenCalledWith(secondId, {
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
    expect(onCreate).toHaveBeenCalledWith(secondId, {
      ...settings,
      autoApprove: true,
      protectedPaths: "db/migrations",
    });
  });

  it("offers Add Project when every project has a Factory, and shows why creating failed", () => {
    const onOpenProject = vi.fn();
    const onClose = vi.fn();
    const tree = render({
      candidates: [],
      onOpenProject,
      onClose,
      error: "Could not create the Factory.",
    });
    expect(tree.some((node) => text(node) === "Every project has a Factory.")).toBe(true);
    expect(tree.find((node) => node.type === ErrorNotice)?.props.message).toBe(
      "Could not create the Factory.",
    );
    expect(button(footer(tree), "Next")).toBeUndefined();
    click(button(footer(tree), "Add Project"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenProject).toHaveBeenCalledOnce();
    const busy = render({ busy: true });
    expect(button(footer(busy), "Next")?.props.disabled).toBe(true);
  });
});

describe("Factory help", () => {
  const groups = ["build", "review", "merge"] as const;

  it("keeps every explanation in one Help section", () => {
    const tree = elements(FactoryHelp());
    expect(tree.find((node) => node.type === "h2")?.props.children).toBe("Help");
    expect(tree.filter((node) => node.props.title).map((node) => node.props.title)).toEqual([
      "Spec stages",
      "Needs attention",
      "Build settings",
      "Review settings",
      "Merge settings",
      "Spec statuses",
      "Branches and clean-up",
    ]);
    const items = tree.filter((node) => node.type === "li").map(text);
    expect(items).toEqual(FACTORY_STAGES);
    expect(tree.filter((node) => node.type === "dt").map(text)).toEqual(
      groups.flatMap((group) => FACTORY_SETTING_HELP[group].map((entry) => entry.label)),
    );
    const all = tree.map(text).join(" ");
    expect(all).toContain("Queued, Building, In review, Deploying and Needs attention.");
    // Only a person queues a task, and Back to Ready stops the work on it.
    expect(all).toContain("A person puts a Ready spec in Queued with Add To Factory Queue.");
    expect(all).toContain("Back to Ready takes a spec out of the queue");
    expect(all).toContain(".github, CODEOWNERS, SECURITY.md or CONSTITUTION.md");
  });

  it("keeps sentences and paragraphs short, without semicolons or dashes", () => {
    const tree = elements(FactoryHelp());
    const paragraphs = tree
      .filter((node) => node.type === "li" || node.type === "dd" || node.type === "p")
      .map(text);
    for (const paragraph of paragraphs) {
      expect(paragraph).not.toMatch(/;|\u2014|--/);
      const sentences = paragraph.split(/(?<=\.)\s+(?=[A-Z"])/);
      expect(sentences.length, paragraph).toBeLessThanOrEqual(3);
      for (const sentence of sentences)
        expect(sentence.split(/\s+/).length, sentence).toBeLessThanOrEqual(25);
    }
  });
});
