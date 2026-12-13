import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectTask, Snapshot } from "../src/bridge/index.js";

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
    // The page keeps its details panel and re-render counter in reducers.
    useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S) {
      const [state, set] = hooks.useState(initial);
      return [state, (action: A) => set((current: S) => reducer(current, action))] as const;
    },
  };
});

import { AnchoredMenu } from "../src/renderer/anchored-menu.js";
import { DropdownMenu } from "../src/renderer/carbon/dropdown-menu.js";
import { DataTable } from "../src/renderer/data-table.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { ProjectFilter } from "../src/renderer/plugins/projects.js";
import { ProjectTaskDetails } from "../src/renderer/plugins/tasks/project-task-details.js";
import { ProjectTaskDialog } from "../src/renderer/plugins/tasks/project-task-dialog.js";
import { ProjectTaskList } from "../src/renderer/plugins/tasks/project-task-list.js";
import {
  emptyTaskDraft,
  type TaskAction,
  type TaskDraft,
} from "../src/renderer/plugins/tasks/project-tasks-model.js";
import {
  ProjectTasksPage,
  type TaskSpecs,
} from "../src/renderer/plugins/tasks/project-tasks-page.js";
import type { ProjectTasksApi } from "../src/renderer/plugins/tasks/project-tasks-session.js";
import { defaultTextStyles } from "../src/renderer/typography.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
type Props = Record<string, unknown>;
type Node = ReturnType<typeof elements>[number];
const call = (props: Props, name: string, ...args: unknown[]) =>
  (props[name] as (...args: unknown[]) => unknown)(...args);
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";
/** Lets the session's fake API replies and their follow-up updates land. */
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};

/** A small stand-in for a DOM element: enough for closest, contains, focus and geometry. */
class FakeElement {
  readonly focus = vi.fn();
  isConnected = true;
  dataset: Record<string, string> = {};
  constructor(
    private readonly options: {
      control?: boolean;
      parent?: FakeElement;
      rect?: { top: number; height: number };
    } = {},
  ) {}
  closest(selector: string) {
    return this.options.control && selector ? this : null;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    return (
      node instanceof FakeElement && !!node.options.parent && this.contains(node.options.parent)
    );
  }
  getBoundingClientRect() {
    const { top = 0, height = 40 } = this.options.rect ?? {};
    return { top, height, bottom: top + height, right: 100, left: 0, width: 100, x: 0, y: top };
  }
}

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  specId: uuid(101),
  name: "Write docs",
  status: "ready",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...overrides,
});
const event = (extra: Props = {}) => ({
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
  ...extra,
});

let stored: Record<string, string>;
let active: unknown;
let found: FakeElement | null;
beforeEach(() => {
  stored = {};
  active = null;
  found = null;
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  // The table's ticker listens for visibility and resize events.
  const fakeDocument = Object.assign(new EventTarget(), {
    hidden: false,
    querySelector: vi.fn(() => found),
  });
  Object.defineProperty(fakeDocument, "activeElement", { get: () => active });
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored[key] ?? null,
    setItem: (key: string, value: string) => {
      stored[key] = value;
    },
    removeItem: (key: string) => {
      delete stored[key];
    },
  });
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("details panel interaction", () => {
  function setup(focusOnOpen: boolean) {
    const onEdit = vi.fn();
    const onOpenSpec = vi.fn();
    const onClose = vi.fn();
    const title = new FakeElement();
    const shown = task();
    const tree = harness().render(
      () =>
        ProjectTaskDetails({
          task: shown,
          status: "Ready",
          focusOnOpen,
          onEdit,
          onOpenSpec,
          onClose,
        }),
      (output) => {
        const heading = elements(output).find((node) => node.type === "h2");
        (heading?.props.ref as { current: unknown }).current = title;
      },
    );
    return { tree: elements(tree), onEdit, onOpenSpec, onClose, title, shown };
  }

  it("takes focus when opened from the keyboard and closes on Escape", () => {
    const panel = setup(true);
    expect(panel.title.focus).toHaveBeenCalledTimes(1);
    const aside = panel.tree[0]?.props as Props;
    const other = event({ key: "Enter" });
    call(aside, "onKeyDown", other);
    expect(other.preventDefault).not.toHaveBeenCalled();
    expect(panel.onClose).not.toHaveBeenCalled();
    const escapeKey = event({ key: "Escape" });
    call(aside, "onKeyDown", escapeKey);
    expect(escapeKey.preventDefault).toHaveBeenCalled();
    expect(escapeKey.stopPropagation).toHaveBeenCalled();
    expect(panel.onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves focus alone after a click, and opens the editor and the spec", () => {
    const panel = setup(false);
    expect(panel.title.focus).not.toHaveBeenCalled();
    const edit = panel.tree.find((node) => node.props.children === "Edit");
    call(edit?.props as Props, "onClick");
    expect(panel.onEdit).toHaveBeenCalledWith(panel.shown);
    const spec = panel.tree.find((node) => node.props.children === "Open spec");
    call(spec?.props as Props, "onClick");
    expect(panel.onOpenSpec).toHaveBeenCalledWith(panel.shown);
  });
});

describe("task dialog tags", () => {
  function setup(initial: TaskDraft = { ...emptyTaskDraft(), name: "Docs" }) {
    const onSave = vi.fn();
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectTaskDialog({
            editing: false,
            initial,
            knownTags: ["api"],
            busy: false,
            error: "",
            onSave,
            onClose() {},
          }),
        ),
      );
      return tree;
    };
    render();
    const input = () => {
      const props = tree.find((node) => node.props.labelText === "Tags")?.props;
      if (!props) throw new Error("Missing tag field");
      return props;
    };
    const tags = () =>
      tree
        .filter((node) => typeof node.props.dismissTooltipLabel === "string")
        .map((node) => node.props.text);
    // Command or Control with Enter saves from anywhere in the dialog.
    const save = () => {
      const modal = tree.find((node) => node.props.footer !== undefined);
      call(modal?.props as Props, "onKeyDown", event({ key: "Enter", metaKey: true }));
    };
    return { render, input, tags, save, onSave, tree: () => tree };
  }

  it("adds tags on Enter and comma, removes them, and saves text left in the field", () => {
    const dialog = setup();
    call(dialog.input(), "onChange", { target: { value: "UI" } });
    dialog.render();
    const enter = event({ key: "Enter" });
    call(dialog.input(), "onKeyDown", enter);
    expect(enter.preventDefault).toHaveBeenCalled();
    dialog.render();
    expect(dialog.tags()).toEqual(["UI"]);
    expect(dialog.input().value).toBe("");
    // A comma ends a tag; a repeat in another case is dropped.
    call(dialog.input(), "onChange", { target: { value: "ui, bug," } });
    dialog.render();
    expect(dialog.tags()).toEqual(["UI", "bug"]);
    // Backspace in an empty field removes the last tag; a tag's dismiss button removes it.
    call(dialog.input(), "onKeyDown", event({ key: "Backspace" }));
    dialog.render();
    expect(dialog.tags()).toEqual(["UI"]);
    const dismiss = dialog.tree().find((node) => node.props.text === "UI");
    call(dismiss?.props as Props, "onClose");
    dialog.render();
    expect(dialog.tags()).toEqual([]);
    // Text still in the field when saving becomes a tag.
    call(dialog.input(), "onChange", { target: { value: "api" } });
    dialog.render();
    dialog.save();
    expect(dialog.onSave).toHaveBeenCalledWith(expect.objectContaining({ tags: ["api"] }));
  });

  it("keeps a tag that is too long in the field with its error and does not save", () => {
    const dialog = setup();
    call(dialog.input(), "onChange", { target: { value: "x".repeat(33) } });
    dialog.render();
    dialog.save();
    dialog.render();
    expect(dialog.onSave).not.toHaveBeenCalled();
    expect(dialog.input()).toMatchObject({
      value: "x".repeat(33),
      invalid: true,
      invalidText: "Use at most 32 characters per tag",
    });
  });
});

describe("dropdown menu interaction", () => {
  const groups = [[{ id: "a", label: "A", disabled: false, run() {} }]];
  function setup() {
    const trigger = new FakeElement({ rect: { top: 10, height: 20 } });
    const render = () =>
      elements(
        harness().render(
          () =>
            DropdownMenu({ label: "More", iconOnly: true, active: true, disabled: false, groups }),
          (output) => {
            (elements(output)[1]?.props.ref as { current: unknown }).current = trigger;
          },
        ),
      );
    return { render };
  }

  it("opens on ArrowUp at the last item and leaves Alt+Arrow keys to the surrounding control", () => {
    const menu = setup();
    const button = menu.render()[1]?.props as Props;
    const alt = event({ key: "ArrowDown", altKey: true });
    call(button, "onKeyDown", alt);
    expect(alt.preventDefault).not.toHaveBeenCalled();
    expect(menu.render().some((node) => node.type === AnchoredMenu)).toBe(false);
    const up = event({ key: "ArrowUp", altKey: false });
    call(button, "onKeyDown", up);
    expect(up.preventDefault).toHaveBeenCalled();
    const anchored = menu.render().find((node) => node.type === AnchoredMenu);
    expect(anchored?.props).toMatchObject({ initialFocus: "last", groups });
  });
});

describe("table row activation", () => {
  function setup(onActivate?: (id: string) => void) {
    const onSelect = vi.fn();
    const onActions = vi.fn();
    const tree = harness().render(() => {
      const element = DataTable({
        tableId: "mcp-servers",
        rows: [{ id: "deepwiki", label: "DeepWiki" }],
        columns: [{ key: "label", title: "Label", width: 180 }],
        initialSort: "label",
        display: (row, key) => row[key],
        selected: undefined,
        onSelect,
        onActions,
        ...(onActivate ? { onActivate } : {}),
        lines: { horizontal: true, vertical: false, heading: true },
        density: "medium",
        fit: true,
        textStyles: defaultTextStyles,
      });
      return (element.type as (props: unknown) => unknown)(element.props);
    });
    const row = elements(tree).find((node: Node) => node.props["data-row-id"] === "deepwiki");
    if (!row) throw new Error("Missing row");
    return { row: row.props, onSelect, onActions };
  }

  it("activates a focused row on Enter, but not from a control inside it", () => {
    const onActivate = vi.fn();
    const table = setup(onActivate);
    expect(table.row.tabIndex).toBe(0);
    const row = new FakeElement();
    const enter = event({ key: "Enter", target: row, currentTarget: row });
    call(table.row, "onKeyDown", enter);
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(onActivate).toHaveBeenCalledWith("deepwiki");

    onActivate.mockClear();
    const control = new FakeElement({ control: true });
    call(table.row, "onKeyDown", event({ key: "Enter", target: control, currentTarget: row }));
    call(table.row, "onKeyDown", event({ key: " ", target: row, currentTarget: row }));
    expect(onActivate).not.toHaveBeenCalled();

    // A click on the row selects it; a click on a control inside it does not.
    call(table.row, "onClick", { target: row });
    expect(table.onSelect).toHaveBeenCalledWith("deepwiki");
    table.onSelect.mockClear();
    call(table.row, "onClick", { target: control });
    expect(table.onSelect).not.toHaveBeenCalled();
  });

  it("leaves rows out of the tab order and Enter unhandled without onActivate", () => {
    const table = setup();
    expect(table.row.tabIndex).toBeUndefined();
    const row = new FakeElement();
    const enter = event({ key: "Enter", target: row, currentTarget: row });
    call(table.row, "onKeyDown", enter);
    expect(enter.preventDefault).not.toHaveBeenCalled();
  });
});

/** The page for one loaded project, `/code/app`, with a fake tasks API. */
function onePage(tasks: ProjectTask[], specs?: TaskSpecs) {
  const board = { tasks };
  const api = {
    projectTasks: vi.fn(async () => board),
    moveProjectTask: vi.fn(async () => board),
    reorderProjectTask: vi.fn(async () => board),
    saveProjectTask: vi.fn(async () => board),
    deleteProjectTask: vi.fn(async () => board),
  };
  const snapshot = {
    databaseEpoch: 1,
    pluginRevisions: { tasks: 0 },
    knownProjects: [
      {
        id: uuid(10),
        instanceId: uuid(10),
        path: "/code/app",
        openedAt: "2026-12-01T00:00:00.000Z",
        loaded: { active: true, chatIds: [], workerIds: [] },
      },
    ],
  } as unknown as Snapshot;
  let tree: Node[] = [];
  const render = () => {
    tree = elements(
      harness().render(() =>
        ProjectTasksPage({
          api: api as unknown as ProjectTasksApi,
          snapshot,
          active: true,
          ...(specs ? { specs } : {}),
          onOpenProject() {},
          lines: { horizontal: true, vertical: false, heading: true },
          density: "medium",
          fit: false,
          textStyles: defaultTextStyles,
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
  const find = (type: unknown) => tree.find((node) => node.type === type)?.props as Props;
  const list = () => find(ProjectTaskList);
  const panel = () =>
    find(ProjectTaskDetails) as
      | { task: ProjectTask; focusOnOpen: boolean; onOpenSpec?: unknown }
      | undefined;
  /** Opens the task's row menu and returns its actions. */
  const menu = (entry: ProjectTask) => {
    call(list(), "onActions", entry.id, { x: 1, y: 2, width: 3, height: 4 });
    render();
    return ((find(AnchoredMenu)?.groups ?? []) as TaskAction[][]).flat();
  };
  const action = (entry: ProjectTask, label: string) => {
    const found = menu(entry).find((item) => item.label === label);
    if (!found) throw new Error(`Missing ${label}`);
    return found;
  };
  return { api, render, load, find, list, panel, menu, action };
}
const identity = { projectId: uuid(10), databaseEpoch: 1 };

describe("page details wiring", () => {
  const first = task();
  const second = task({ id: uuid(2), specId: uuid(102), name: "Ship", position: 1 });

  it("shows the list only, with no board or view switch", async () => {
    const page = onePage([first, second]);
    const tree = await page.load();
    expect(page.list().tasks).toEqual([first, second]);
    expect(tree.some((node) => node.props["aria-label"] === "Task view")).toBe(false);
  });

  it("opens the list's task on row click and on Enter, and returns focus on close", async () => {
    const page = onePage([first, second]);
    await page.load();
    call(page.list(), "onSelect", second.id);
    page.render();
    expect(page.list().selected).toBe(second.id);
    expect(page.panel()).toMatchObject({ task: second, focusOnOpen: false });

    const opener = new FakeElement();
    active = opener;
    call(page.list(), "onActivate", first.id);
    page.render();
    expect(page.list().selected).toBe(first.id);
    expect(page.panel()).toMatchObject({ task: first, focusOnOpen: true });

    // Unknown ids select without opening anything new.
    call(page.list(), "onSelect", uuid(99));
    call(page.list(), "onActivate", uuid(99));
    page.render();
    expect(page.panel()).toMatchObject({ task: first });

    call(page.panel() as Props, "onClose");
    page.render();
    expect(page.panel()).toBeUndefined();
    expect(opener.focus).toHaveBeenCalledTimes(1);

    // A detached opener falls back to the task's row.
    const row = new FakeElement();
    found = row;
    opener.isConnected = false;
    call(page.list(), "onSelect", second.id);
    page.render();
    call(page.panel() as Props, "onClose");
    expect(row.focus).toHaveBeenCalledTimes(1);
    expect(opener.focus).toHaveBeenCalledTimes(1);
  });

  it("offers a Ready task's moves and deletes through the session", async () => {
    const page = onePage([first, second]);
    await page.load();
    // Without the Specs and Factory plugins a task can only be edited, finished or deleted.
    expect(page.menu(second).map((item) => item.label)).toEqual(["Edit", "Mark done", "Delete"]);
    expect(page.find(AnchoredMenu).label).toBe(`More actions for ${second.name}`);
    page.action(second, "Mark done").run();
    page.render();
    expect(page.find(AnchoredMenu)).toBeUndefined();
    expect(page.api.moveProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: second.id,
      revision: second.revision,
      to: "done",
    });
    await settle();
    page.render();

    page.action(second, "Delete").run();
    expect(page.api.deleteProjectTask).toHaveBeenCalledWith({ ...identity, id: second.id });
    await settle();

    // New task from the list opens the editor.
    page.render();
    call(page.list(), "onAdd");
    page.render();
    expect(page.find(ProjectTaskDialog)).toBeDefined();
  });

  it("reorders the Factory's queue and sends a queued task back to Ready", async () => {
    const a = task({ status: "factory-queued" });
    const b = task({ id: uuid(2), name: "Ship", status: "factory-queued", position: 1 });
    const page = onePage([a, b]);
    await page.load();
    expect(page.menu(a).map((item) => item.label)).toEqual([
      "Edit",
      "Back to Ready",
      "Move up",
      "Move down",
      "Move to top",
      "Move to bottom",
      "Delete",
    ]);
    page.action(a, "Move down").run();
    expect(page.api.reorderProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: a.id,
      revision: a.revision,
      index: 1,
    });
    await settle();
    page.render();
    page.action(b, "Back to Ready").run();
    expect(page.api.moveProjectTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: b.id, to: "ready" }),
    );
    await settle();
  });

  it("edits a task's name and tags without sending a description or a status", async () => {
    const page = onePage([first, second]);
    await page.load();
    page.action(second, "Edit").run();
    page.render();
    const dialog = page.find(ProjectTaskDialog);
    expect(dialog.editing).toBe(true);
    expect(dialog.initial).toEqual({ name: "Ship", description: "", tags: [] });
    call(dialog, "onSave", { name: "Ship it", description: "Ignored", tags: ["ui"] });
    expect(page.api.saveProjectTask).toHaveBeenCalledWith({
      ...identity,
      id: second.id,
      revision: second.revision,
      name: "Ship it",
      description: "",
      tags: ["ui"],
    });
    await settle();
    page.render();
    expect(page.find(ProjectTaskDialog)).toBeUndefined();
  });
});

describe("every project's tasks in the list", () => {
  const app = uuid(10);
  const api = uuid(11);
  const mine = task();
  const theirs = task({ id: uuid(2), specId: uuid(102), name: "Ship API" });
  function setup(allTasks?: () => Promise<unknown>, specs?: TaskSpecs) {
    const boards = [
      { projectId: api, tasks: [theirs] },
      { projectId: app, tasks: [mine] },
    ];
    const client = {
      projectTasks: vi.fn(async () => ({ tasks: [mine] })),
      allProjectTasks: vi.fn(allTasks ?? (async () => ({ boards, omitted: 1 }))),
      moveProjectTask: vi.fn(),
      reorderProjectTask: vi.fn(),
      saveProjectTask: vi.fn(async () => ({ tasks: [theirs] })),
      deleteProjectTask: vi.fn(async () => ({ tasks: [] })),
    };
    /** A loaded known project, under a runtime ID equal to its stored one. */
    const loaded = (id: string, path: string, active: boolean) => ({
      id,
      instanceId: id,
      path,
      openedAt: "2026-12-01T00:00:00.000Z",
      loaded: { active, chatIds: [], workerIds: [] },
    });
    const snapshot = {
      databaseEpoch: 1,
      pluginRevisions: { tasks: 0 },
      // In path order, as the backend lists known projects.
      knownProjects: [loaded(api, "/code/api", false), loaded(app, "/code/app", true)],
    } as unknown as Snapshot;
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectTasksPage({
            api: client as unknown as ProjectTasksApi,
            snapshot,
            active: true,
            ...(specs ? { specs } : {}),
            onOpenProject() {},
            lines: { horizontal: true, vertical: false, heading: true },
            density: "medium",
            fit: false,
            textStyles: defaultTextStyles,
          }),
        ),
      );
      return tree;
    };
    const load = async () => {
      for (let pass = 0; pass < 3; pass++) {
        render();
        await settle();
      }
      return render();
    };
    const find = (type: unknown) => tree.find((node) => node.type === type)?.props as Props;
    const list = () => find(ProjectTaskList);
    const filter = () =>
      elements(list().pageActionBar).find((node) => node.type === ProjectFilter)?.props as Props;
    return { client, render, load, find, list, filter };
  }

  it("lists every project's tasks with their project, and changes a task in its own project", async () => {
    const page = setup();
    const tree = await page.load();
    expect(page.client.allProjectTasks).toHaveBeenCalledWith({ databaseEpoch: 1 });
    expect(page.filter().value).toBe("");
    const boards = page.list().projects as { label: string; tasks: ProjectTask[] }[];
    expect(boards.map((board) => [board.label, board.tasks.map((entry) => entry.name)])).toEqual([
      ["api", ["Ship API"]],
      ["app", ["Write docs"]],
    ]);
    expect(text(tree.find((node) => node.props.className === "project-tasks-omitted"))).toBe(
      "1 project with older tasks is not listed. Choose a project to see its tasks.",
    );

    // Selecting api's task opens it; its menu deletes it in api.
    call(page.list(), "onSelect", theirs.id);
    page.render();
    expect(page.find(ProjectTaskDetails)).toMatchObject({ task: theirs });
    call(page.list(), "onActions", theirs.id, { x: 1, y: 2, width: 3, height: 4 });
    page.render();
    const remove = (page.find(AnchoredMenu).groups as TaskAction[][])
      .flat()
      .find((action) => action.label === "Delete");
    remove?.run();
    await settle();
    expect(page.client.deleteProjectTask).toHaveBeenCalledWith({
      projectId: api,
      databaseEpoch: 1,
      id: theirs.id,
    });
  });

  it("opens another project's task's spec in that project", async () => {
    const open = vi.fn();
    const page = setup(undefined, { open });
    await page.load();
    call(page.list(), "onSelect", theirs.id);
    page.render();
    call(page.find(ProjectTaskDetails), "onOpenSpec", theirs);
    expect(open).toHaveBeenCalledWith({ project: api, specId: theirs.specId });
  });

  it("asks a new task's project and creates it there", async () => {
    const page = setup();
    await page.load();
    call(page.list(), "onAdd");
    page.render();
    const dialog = () => page.find(ProjectTaskDialog);
    expect((dialog().project as Props).value).toBe(app);
    call(dialog().project as Props, "onChoose", api);
    page.render();
    expect((dialog().project as Props).value).toBe(api);
    // A new task names no status: the backend puts it in Draft with a new spec.
    expect(dialog().initial).toEqual(emptyTaskDraft());
    call(dialog(), "onSave", { ...emptyTaskDraft(), name: "Docs for API", description: "Why" });
    await settle();
    expect(page.client.saveProjectTask).toHaveBeenCalledWith({
      projectId: api,
      databaseEpoch: 1,
      name: "Docs for API",
      description: "Why",
      tags: [],
    });
  });

  it("shows one project's tasks when filtered, as before", async () => {
    const page = setup();
    await page.load();
    call(page.filter(), "onChoose", app);
    await page.load();
    expect(page.list().projects).toBeUndefined();
    expect(page.client.projectTasks).toHaveBeenCalledWith({ projectId: app, databaseEpoch: 1 });
    call(page.list(), "onAdd");
    page.render();
    expect(page.find(ProjectTaskDialog).project).toBeUndefined();
  });

  it("names why every project's tasks could not be read", async () => {
    const page = setup(async () => {
      throw new Error("The database is closed.");
    });
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not load tasks. The database is closed.",
    });
  });
});

describe("specs and the Factory from the list", () => {
  const ready = task();
  const specs = () => ({
    open: vi.fn(),
    run: vi.fn(async () => undefined),
    queue: vi.fn(async () => ({ tasks: [] })),
  });

  it("offers Open spec, Add To Factory Queue and Run Manually on a Ready task", async () => {
    const plugins = specs();
    const page = onePage([ready], plugins);
    await page.load();
    expect(page.menu(ready).map((item) => item.label)).toEqual([
      "Edit",
      "Open spec",
      "Add To Factory Queue",
      "Run Manually",
      "Mark done",
      "Delete",
    ]);
    page.action(ready, "Open spec").run();
    expect(plugins.open).toHaveBeenCalledWith({ project: uuid(10), specId: ready.specId });
    // The details panel opens the spec too.
    page.render();
    call(page.list(), "onSelect", ready.id);
    page.render();
    call(page.find(ProjectTaskDetails), "onOpenSpec", ready);
    expect(plugins.open).toHaveBeenCalledTimes(2);
  });

  it("adds a Ready task to the Factory queue and reads the list again", async () => {
    const plugins = specs();
    const page = onePage([ready], plugins);
    await page.load();
    page.action(ready, "Add To Factory Queue").run();
    expect(plugins.queue).toHaveBeenCalledWith({
      ...identity,
      taskId: ready.id,
      revision: ready.revision,
    });
    await settle();
    expect(page.api.projectTasks).toHaveBeenCalledTimes(2);
  });

  it("runs a task manually through its plan's workflow", async () => {
    const plugins = specs();
    const page = onePage([ready], plugins);
    await page.load();
    page.action(ready, "Run Manually").run();
    expect(plugins.run).toHaveBeenCalledWith(identity, ready.specId);
    await settle();
    expect(page.api.projectTasks).toHaveBeenCalledTimes(2);
  });

  it("names why a task could not be queued or run", async () => {
    const plugins = specs();
    plugins.queue.mockRejectedValue(new Error("Approve every step of the spec first."));
    plugins.run.mockRejectedValue(new Error("The plan has no tasks."));
    const page = onePage([ready], plugins);
    await page.load();
    page.action(ready, "Add To Factory Queue").run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not add the spec to the Factory queue. Approve every step of the spec first.",
    });
    page.action(ready, "Run Manually").run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not open the plan's workflow. The plan has no tasks.",
    });
  });

  it("opens a new task's spec once it is saved, but not after an edit", async () => {
    const plugins = specs();
    const created = task({ id: uuid(3), specId: uuid(103), name: "New", status: "spec" });
    const page = onePage([ready], plugins);
    await page.load();
    page.api.saveProjectTask.mockResolvedValueOnce({ tasks: [created, ready] });
    call(page.list(), "onAdd");
    page.render();
    call(page.find(ProjectTaskDialog), "onSave", { name: "New", description: "Why", tags: [] });
    await settle();
    expect(plugins.open).toHaveBeenCalledExactlyOnceWith({
      project: uuid(10),
      specId: created.specId,
    });

    page.render();
    page.action(ready, "Edit").run();
    page.render();
    call(page.find(ProjectTaskDialog), "onSave", { name: "Renamed", description: "", tags: [] });
    await settle();
    expect(plugins.open).toHaveBeenCalledTimes(1);
  });

  it("names no spec actions while the Specs and Factory plugins are off", async () => {
    const page = onePage([ready]);
    await page.load();
    call(page.list(), "onSelect", ready.id);
    page.render();
    expect(page.panel()?.onOpenSpec).toBeUndefined();
    const labels = page.menu(ready).map((item) => item.label);
    for (const label of ["Open spec", "Add To Factory Queue", "Run Manually"])
      expect(labels).not.toContain(label);
  });
});
