import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FACTORY_DEFAULT_SETTINGS, type ProjectTask, type Snapshot } from "../src/bridge/index.js";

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
import { PageTitle } from "../src/renderer/page-title.js";
import type { FactoryApi } from "../src/renderer/plugins/factory/factory-api.js";
import { ProjectPicker } from "../src/renderer/plugins/projects.js";
import { ContextFields } from "../src/renderer/plugins/specs/specs-context.js";
import { PendingContext } from "../src/renderer/plugins/tasks/pending-context.js";
import { ProjectChats } from "../src/renderer/plugins/tasks/project-chats.js";
import {
  type IssueSpecs,
  type ProjectGithubApi,
  ProjectIssues,
  ProjectPullRequests,
} from "../src/renderer/plugins/tasks/project-github.js";
import { ProjectSettings } from "../src/renderer/plugins/tasks/project-settings.js";
import { ProjectTaskDetails } from "../src/renderer/plugins/tasks/project-task-details.js";
import { ProjectTaskDialog } from "../src/renderer/plugins/tasks/project-task-dialog.js";
import { ProjectTaskList } from "../src/renderer/plugins/tasks/project-task-list.js";
import {
  emptyTaskDraft,
  type TaskAction,
  type TaskDraft,
} from "../src/renderer/plugins/tasks/project-tasks-model.js";
import { ProjectTasksPage } from "../src/renderer/plugins/tasks/project-tasks-page.js";
import type { ProjectTasksApi } from "../src/renderer/plugins/tasks/project-tasks-session.js";
import {
  FactoryQueueDialog,
  queueAsks,
  queueChoices,
} from "../src/renderer/plugins/tasks/queue-dialog.js";
import type { TaskSpecs } from "../src/renderer/plugins/tasks/spec-actions.js";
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

it("submits mixed pending items in order only after the new project is confirmed", () => {
  const initial = { ...emptyTaskDraft(), name: "Docs", description: "Explain setup" };
  const onSave = vi.fn();
  const project = {
    projects: ["one", "two"].map((id) => ({ id, path: id, active: true, loaded: true })),
    value: "one",
    onChoose(id: string) {
      project.value = id;
    },
  };
  const render = () =>
    harness().render(() => {
      const modal = ProjectTaskDialog({
        editing: false,
        initial,
        knownTags: [],
        busy: false,
        error: "",
        project,
        onSave,
        onClose() {},
      });
      const children = elements(modal);
      const pending = children.find((node) => node.type === PendingContext);
      const controls = elements(
        PendingContext(pending?.props as Parameters<typeof PendingContext>[0]),
      );
      return [...children, ...controls];
    });
  const choose = (name: string) => {
    const button = render().find(
      (node) => node.props["aria-label"] === name || (node.props.onClick && text(node) === name),
    );
    if (!button) throw new Error(`Missing ${name}`);
    expect(button.props.disabled).toBeFalsy();
    call(button.props, "onClick");
  };
  const change = (draft: unknown) =>
    call(render().find((node) => node.type === ContextFields)?.props as Props, "onChange", draft);
  const submit = () =>
    call(render()[0]?.props as Props, "onKeyDown", event({ key: "Enter", ctrlKey: true }));
  const note = { kind: "note", title: "Brief", text: "Scope" };
  const file = { kind: "file", path: "guide.md" };
  const link = { kind: "link", url: "https://example.org", label: "Guide" };
  choose("Add note");
  change(note);
  submit();
  expect(onSave).not.toHaveBeenCalled();
  choose("Add");
  choose("Add file");
  change(file);
  choose("Add in one");
  choose("Add link");
  change({ ...link, label: "" });
  choose("Add");
  choose("Edit https://example.org");
  change(link);
  choose("Apply changes");
  call(render().find((node) => node.props.labelText === "Project")?.props as Props, "onChange", {
    target: { value: "two" },
  });
  submit();
  expect(onSave).not.toHaveBeenCalled();
  choose("Confirm guide.md in two");
  submit();
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...initial, context: [note, file, link] });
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
  const board: import("../src/bridge/index.js").ProjectTaskBoard = { tasks };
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

describe("one project at a time", () => {
  const app = uuid(10);
  const api = uuid(11);
  const mine = task();
  const theirs = task({ id: uuid(2), specId: uuid(102), name: "Ship API" });
  function setup(
    options: { factory?: Partial<FactoryApi>; github?: boolean; chats?: boolean } = {},
  ) {
    const client = {
      projectTasks: vi.fn(async ({ projectId }: { projectId: string }) => ({
        tasks: projectId === api ? [theirs] : [mine],
      })),
      moveProjectTask: vi.fn(),
      reorderProjectTask: vi.fn(),
      saveProjectTask: vi.fn(async () => ({ tasks: [theirs] })),
      deleteProjectTask: vi.fn(async () => ({ tasks: [] })),
    };
    const factoryApi = {
      listAll: vi.fn(async () => ({ factories: [{ projectId: app, enabled: true }] })),
      ...options.factory,
    } as unknown as FactoryApi;
    const github = {
      read: vi.fn(async ({ projectIds }: { projectIds: string[] }) => ({
        databaseEpoch: 1,
        projects: projectIds.map((projectId) => ({ projectId, state: "not-connected" })),
      })),
      issue: vi.fn(async ({ number }: { number: number }) => ({
        number,
        title: `Issue ${number}`,
        body: "The login page loops.",
        bodyTruncated: false,
      })),
    };
    const chatList = vi.fn((projectId: string) =>
      projectId === app ? [{ id: "chat-1", title: "Chat 1" }] : undefined,
    );
    const openChat = vi.fn();
    const open = vi.fn();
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
      pluginRevisions: { tasks: 0, factory: 2 },
      // In path order, as the backend lists known projects; the second is the active one.
      knownProjects: [
        loaded(api, "/code/api", false),
        loaded(app, "/code/app", true),
        { id: uuid(12), path: "/code/old", openedAt: "2026-11-01T00:00:00.000Z" },
      ],
    } as unknown as Snapshot;
    let shown = true;
    let focus: { project: string } | undefined;
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectTasksPage({
            api: client as unknown as ProjectTasksApi,
            snapshot,
            active: shown,
            focus,
            specs: { open },
            ...(options.factory ? { factory: { api: factoryApi } } : {}),
            ...(options.github ? { github: github as unknown as ProjectGithubApi } : {}),
            ...(options.chats ? { chats: { list: chatList, open: openChat } } : {}),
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
    const bar = () => elements(find(PageTitle).actionBarItems);
    const picker = () => bar().find((node) => node.type === ProjectPicker)?.props as Props;
    const tabs = () => tree.find((node) => typeof node.props.selectedIndex === "number")?.props;
    const tabNames = () =>
      tree
        .filter((node) => (node.type as { displayName?: string }).displayName === "Tab")
        .map(text);
    /** Chooses a tab by its name, as a click on it does. */
    const choose = async (name: string) => {
      call(tabs() as Props, "onChange", { selectedIndex: tabNames().indexOf(name) });
      return load();
    };
    const selected = () => tabNames()[tabs()?.selectedIndex as number];
    return {
      client,
      factoryApi,
      github,
      chatList,
      openChat,
      open,
      render,
      load,
      find,
      list,
      bar,
      picker,
      tabNames,
      choose,
      selected,
      /** Another page asks for `project`, as a spec's breadcrumb does. */
      ask: async (project: string) => {
        focus = { project };
        return load();
      },
      /** Puts another page in front, or the Projects page back in front. */
      show: async (front: boolean) => {
        shown = front;
        return load();
      },
      raise: () => {
        const revisions = snapshot.pluginRevisions as { tasks: number; factory: number };
        revisions.factory += 1;
      },
    };
  }

  it("shows the first known project's tasks, not the active one's, and offers no All projects", async () => {
    const page = setup();
    await page.load();
    expect(page.client.projectTasks).toHaveBeenCalledWith({ projectId: api, databaseEpoch: 1 });
    expect(page.list().tasks).toEqual([theirs]);
    expect(page.list().workspace).toBe("/code/api");
    // The page draws its title above its tabs, so the list draws none.
    expect(page.list().heading).toBe(false);
    expect(page.find(PageTitle).page).toBe("projects");
    expect(page.picker().project).toMatchObject({ id: api });
    expect(page.picker().projects).toHaveLength(3);
    // Without GitHub, chats and the Factory the page has only its Specs tab, and no Factory button.
    expect(page.tabNames()).toEqual(["Specs"]);
    expect(page.bar().some((node) => text(node) === "Factory")).toBe(false);

    // Choosing another project shows its tasks; a new spec is made there without asking.
    call(page.picker(), "onChoose", app);
    await page.load();
    expect(page.list().tasks).toEqual([mine]);
    call(page.list(), "onAdd");
    page.render();
    expect(page.find(ProjectTaskDialog).project).toBeUndefined();
    const draft = { ...emptyTaskDraft(), name: "Docs" };
    const reply = { tasks: [theirs], creation: { id: draft.creationId, taskId: theirs.id } };
    page.client.saveProjectTask.mockResolvedValueOnce(reply);
    call(page.find(ProjectTaskDialog), "onSave", draft);
    await settle();
    expect(page.client.saveProjectTask).toHaveBeenCalledWith({
      projectId: app,
      databaseEpoch: 1,
      creationId: draft.creationId,
      name: "Docs",
      description: "",
      tags: [],
    });
    // The new spec, the one task the save added, opens in its project.
    expect(page.open).toHaveBeenCalledWith({ project: app, specId: theirs.specId });
  });

  it("keeps Chats selected when another page asks for a project", async () => {
    const page = setup({ chats: true });
    await page.load();
    await page.choose("Chats");
    expect(page.selected()).toBe("Chats");
    await page.ask(app);
    expect(page.picker().project).toMatchObject({ id: app });
    expect(page.selected()).toBe("Chats");
    expect(page.chatList).toHaveBeenLastCalledWith(app);
  });

  it("names why a project's tasks could not be read", async () => {
    const page = setup();
    page.client.projectTasks.mockRejectedValue(new Error("The database is closed."));
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not load tasks. The database is closed.",
    });
  });

  it("shows Specs, Pull requests, Issues, Chats and Settings, and keeps the tab as the project changes", async () => {
    const page = setup({ factory: {}, github: true, chats: true });
    await page.load();
    expect(page.tabNames()).toEqual(["Specs", "Pull requests", "Issues", "Chats", "Settings"]);
    expect(page.selected()).toBe("Specs");
    expect(page.list()).toBeDefined();

    await page.choose("Chats");
    expect(page.selected()).toBe("Chats");
    // Only the shown tab renders: the list is gone.
    expect(page.list()).toBeUndefined();
    // The first project is not open, so it has no chats to list.
    expect(page.find(ProjectChats).chats).toBeUndefined();
    call(page.picker(), "onChoose", app);
    await page.load();
    expect(page.selected()).toBe("Chats");
    expect(page.chatList).toHaveBeenLastCalledWith(app);
    expect(page.find(ProjectChats).chats).toEqual([{ id: "chat-1", title: "Chat 1" }]);
    call(page.find(ProjectChats), "onOpen", "chat-1");
    expect(page.openChat).toHaveBeenCalledWith("chat-1");

    await page.choose("Specs");
    expect(page.list().tasks).toEqual([mine]);
  });

  it("reads GitHub only while Pull requests or Issues is shown, once for both, per project", async () => {
    const page = setup({ github: true });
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
    // Issues shows the same read.
    await page.choose("Issues");
    expect(page.github.read).toHaveBeenCalledTimes(1);
    expect(page.find(ProjectIssues)).toMatchObject({ name: "api", read: { state: "ready" } });
    // Another project is read for itself, on the same tab.
    call(page.picker(), "onChoose", app);
    await page.load();
    expect(page.selected()).toBe("Issues");
    expect(page.github.read).toHaveBeenLastCalledWith({ projectIds: [app], databaseEpoch: 1 });
    // Retry again.
    call(page.find(ProjectIssues), "onRetry");
    await page.load();
    expect(page.github.read).toHaveBeenCalledTimes(3);
    // Leaving the page or the tab reads nothing more; coming back reads again.
    await page.show(false);
    await page.choose("Specs");
    await page.show(true);
    expect(page.github.read).toHaveBeenCalledTimes(3);
    await page.choose("Pull requests");
    expect(page.github.read).toHaveBeenCalledTimes(4);
  });

  it("makes a spec from an issue and opens it, then offers Open spec for that issue", async () => {
    const page = setup({ github: true });
    const linked = task({
      id: uuid(3),
      specId: uuid(103),
      name: "Fix login",
      issue: { number: 5 },
    });
    page.client.saveProjectTask.mockResolvedValue({ tasks: [theirs, linked] });
    await page.load();
    await page.choose("Issues");
    const issue = {
      number: 5,
      title: "Fix login",
      author: "bo",
      labels: [],
      comments: 0,
      updatedAt: "2026-12-10T10:00:00.000Z",
    };
    const specs = () => page.find(ProjectIssues).specs as IssueSpecs;
    expect(specs()).toMatchObject({ loaded: true, busy: false });
    expect(specs().of(5)).toBeUndefined();
    specs().make(issue);
    await page.load();
    // The first project is open, so the body is read from GitHub by its stored ID (SEC-4.5.8).
    expect(page.github.issue).toHaveBeenCalledExactlyOnceWith({
      projectId: api,
      databaseEpoch: 1,
      number: 5,
    });
    expect(page.client.saveProjectTask).toHaveBeenCalledExactlyOnceWith({
      projectId: api,
      databaseEpoch: 1,
      name: "Fix login",
      description: "The login page loops.",
      tags: [],
      issue: { number: 5 },
    });
    expect(page.open).toHaveBeenCalledExactlyOnceWith({ project: api, specId: linked.specId });
    expect(specs().of(5)).toEqual(linked);
    specs().open?.(linked);
    expect(page.open).toHaveBeenCalledTimes(2);

    // A project that is not open is not read: its spec takes the title alone.
    call(page.picker(), "onChoose", uuid(12));
    await page.load();
    specs().make(issue);
    await page.load();
    expect(page.github.issue).toHaveBeenCalledTimes(1);
    expect(page.client.saveProjectTask).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: uuid(12), description: "", issue: { number: 5 } }),
    );
  });

  it("names why a spec could not be made from an issue on the Issues tab", async () => {
    const page = setup({ github: true });
    page.client.saveProjectTask.mockRejectedValue(new Error("Issue #5 already has a spec"));
    await page.load();
    await page.choose("Issues");
    (page.find(ProjectIssues).specs as IssueSpecs).make({
      number: 5,
      title: "Fix login",
      author: null,
      labels: [],
      comments: 0,
      updatedAt: "2026-12-10T10:00:00.000Z",
    });
    await page.load();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not create the spec. Issue #5 already has a spec.",
    });
    expect(page.open).not.toHaveBeenCalled();
  });

  it("holds the project's Factory on Settings, only while the page is shown", async () => {
    const page = setup({ factory: {} });
    await page.load();
    expect(page.tabNames()).toEqual(["Specs", "Settings"]);
    await page.choose("Settings");
    expect(page.find(ProjectSettings)).toMatchObject({
      identity: { projectId: api, databaseEpoch: 1 },
      project: { id: api, path: "/code/api" },
      open: true,
      revision: "2:0",
      factory: { api: page.factoryApi },
    });
    // A Factory change passes a new revision, so the Factory reads again.
    page.raise();
    page.render();
    expect(page.find(ProjectSettings).revision).toBe("3:0");
    // Each project has its own, and leaving the page closes it.
    call(page.picker(), "onChoose", app);
    await page.load();
    expect(page.find(ProjectSettings).identity).toEqual({ projectId: app, databaseEpoch: 1 });
    await page.show(false);
    expect(page.find(ProjectSettings)).toBeUndefined();
    await page.show(true);
    expect(page.selected()).toBe("Settings");
    expect(page.find(ProjectSettings)).toBeDefined();
  });
});

describe("specs and the Factory from the list", () => {
  const ready = task();
  const specs = () => ({
    open: vi.fn(),
    queue: vi.fn(async () => ({ tasks: [] })),
  });

  it("offers Open spec and Add to Factory queue on a Ready task, and no Run manually", async () => {
    const plugins = specs();
    const page = onePage([ready], plugins);
    await page.load();
    expect(page.menu(ready).map((item) => item.label)).toEqual([
      "Edit",
      "Open spec",
      "Add to Factory queue",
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
    page.action(ready, "Add to Factory queue").run();
    expect(plugins.queue).toHaveBeenCalledWith({
      ...identity,
      taskId: ready.id,
      revision: ready.revision,
    });
    await settle();
    expect(page.api.projectTasks).toHaveBeenCalledTimes(2);
  });

  it("names why a task could not be queued", async () => {
    const plugins = specs();
    plugins.queue.mockRejectedValue(new Error("Approve every step of the spec first."));
    const page = onePage([ready], plugins);
    await page.load();
    page.action(ready, "Add to Factory queue").run();
    await settle();
    page.render();
    expect(page.find(ErrorNotice)).toMatchObject({
      message: "Could not add the spec to the Factory queue. Approve every step of the spec first.",
    });
  });

  describe("with more than one provider connected", () => {
    const providers = [
      { id: "claude", name: "Claude Code" },
      { id: "codex", name: "Codex" },
    ];
    const choose = () => ({ ...specs(), providers });
    const dialog = (page: ReturnType<typeof onePage>) =>
      page.find(FactoryQueueDialog) as
        | {
            name: string;
            providers: unknown;
            error: string;
            onQueue(build: { provider?: string }): void;
            onClose(): void;
          }
        | undefined;

    it("asks which provider builds the spec, then queues it with that one", async () => {
      const plugins = choose();
      const page = onePage([ready], plugins);
      await page.load();
      page.action(ready, "Add to Factory queue").run();
      page.render();
      expect(plugins.queue).not.toHaveBeenCalled();
      expect(dialog(page)).toMatchObject({ name: ready.name, providers, error: "" });
      dialog(page)?.onQueue({ provider: "codex" });
      expect(plugins.queue).toHaveBeenCalledWith({
        ...identity,
        taskId: ready.id,
        revision: ready.revision,
        provider: "codex",
      });
      await settle();
      page.render();
      expect(dialog(page)).toBeUndefined();
    });

    it("queues with the Factory's provider when none is chosen, and closes on Cancel", async () => {
      const plugins = choose();
      const page = onePage([ready], plugins);
      await page.load();
      page.action(ready, "Add to Factory queue").run();
      page.render();
      dialog(page)?.onClose();
      page.render();
      expect(dialog(page)).toBeUndefined();
      expect(plugins.queue).not.toHaveBeenCalled();

      page.action(ready, "Add to Factory queue").run();
      page.render();
      dialog(page)?.onQueue({});
      expect(plugins.queue).toHaveBeenCalledWith({
        ...identity,
        taskId: ready.id,
        revision: ready.revision,
      });
    });

    it("keeps the dialog open with the reason when the spec could not be queued", async () => {
      const plugins = choose();
      plugins.queue.mockRejectedValue(new Error("Codex is not connected."));
      const page = onePage([ready], plugins);
      await page.load();
      page.action(ready, "Add to Factory queue").run();
      page.render();
      dialog(page)?.onQueue({ provider: "codex" });
      await settle();
      page.render();
      expect(dialog(page)?.error).toBe(
        "Could not add the spec to the Factory queue. Codex is not connected.",
      );
      // The dialog shows the reason, so the page does not show it twice.
      expect(page.find(ErrorNotice)).toBeUndefined();
    });
  });

  it("keeps failed context saves editable and opens the committed retry only once", async () => {
    const plugins = specs();
    const draft = {
      ...emptyTaskDraft(),
      name: "New",
      description: "Why",
      context: [{ kind: "file" as const, path: "missing.md" }],
    };
    const created = task({ id: uuid(7), specId: uuid(107), name: "New" });
    const page = onePage([created], plugins);
    await page.load();
    call(page.list(), "onAdd");
    page.render();
    page.api.saveProjectTask.mockRejectedValueOnce(new Error("Context item 1 could not be read."));
    call(page.find(ProjectTaskDialog), "onSave", draft);
    call(page.find(ProjectTaskDialog), "onSave", draft);
    await settle();
    page.render();
    expect(page.api.saveProjectTask).toHaveBeenCalledTimes(1);
    expect(page.find(ProjectTaskDialog).error).toContain("Context item 1");
    expect(plugins.open).not.toHaveBeenCalled();
    const corrected = { ...draft, context: [{ kind: "file", path: "README.md" }] };
    page.api.saveProjectTask.mockResolvedValueOnce({
      tasks: [ready, created],
      creation: { id: draft.creationId, taskId: created.id },
    });
    call(page.find(ProjectTaskDialog), "onSave", corrected);
    await settle();
    page.render();
    expect(page.api.saveProjectTask).toHaveBeenLastCalledWith({ ...identity, ...corrected });
    expect(page.find(ProjectTaskDialog)).toBeUndefined();
    expect(plugins.open).toHaveBeenCalledExactlyOnceWith({
      project: identity.projectId,
      specId: created.specId,
    });
  });

  it("keeps the draft open if the host returns a name match without confirming context", async () => {
    const plugins = specs();
    const page = onePage([], plugins);
    await page.load();
    call(page.list(), "onAdd");
    page.render();
    page.api.saveProjectTask.mockResolvedValueOnce({ tasks: [ready] });
    call(page.find(ProjectTaskDialog), "onSave", {
      ...emptyTaskDraft(),
      name: ready.name,
      context: [{ kind: "file", path: "source.md" }],
    });
    await settle();
    page.render();
    expect(page.find(ProjectTaskDialog).error).toContain("confirm the saved spec");
    expect(plugins.open).not.toHaveBeenCalled();
  });

  it("closes a saved draft and reports a failed open without saving again", async () => {
    const plugins = specs();
    plugins.open.mockRejectedValueOnce(new Error("Unavailable"));
    const page = onePage([], plugins);
    await page.load();
    call(page.list(), "onAdd");
    page.render();
    const draft = { ...emptyTaskDraft(), name: ready.name };
    page.api.saveProjectTask.mockResolvedValueOnce({
      tasks: [ready],
      creation: { id: draft.creationId, taskId: ready.id },
    });
    call(page.find(ProjectTaskDialog), "onSave", draft);
    await settle();
    page.render();
    expect(page.find(ProjectTaskDialog)).toBeUndefined();
    expect(page.find(ErrorNotice).message).toContain("open the saved spec");
    expect(page.api.saveProjectTask).toHaveBeenCalledTimes(1);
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

  it("names no spec actions when none are offered", async () => {
    const page = onePage([ready]);
    await page.load();
    call(page.list(), "onSelect", ready.id);
    page.render();
    expect(page.panel()?.onOpenSpec).toBeUndefined();
    const labels = page.menu(ready).map((item) => item.label);
    for (const label of ["Open spec", "Add to Factory queue", "Run manually"])
      expect(labels).not.toContain(label);
  });
});

describe("Add to Factory queue dialog", () => {
  const providers = [
    { id: "claude", name: "Claude Code" },
    { id: "codex", name: "Codex" },
  ];

  it("asks even for one connected provider and lists the Factory's provider first", () => {
    expect(queueAsks(undefined)).toBe(false);
    expect(queueAsks(providers.slice(0, 1))).toBe(true);
    expect(queueAsks(providers)).toBe(true);
    expect(queueChoices(providers)).toEqual([
      { value: "", label: "Factory default" },
      { value: "claude", label: "Claude Code" },
      { value: "codex", label: "Codex" },
    ]);
  });

  it("refreshes reasoning for a model and clears both choices on provider change", async () => {
    const onQueue = vi.fn();
    const modelOptions = vi.fn(async () => [
      {
        id: "m",
        name: "Model",
        category: "model" as const,
        currentValue: "one",
        options: [{ name: "Two", value: "two", group: "Models" }],
      },
      {
        id: "effort",
        name: "Reasoning",
        category: "thought_level" as const,
        currentValue: "low",
        options: [{ name: "High", value: "high" }],
      },
    ]);
    const render = () =>
      harness().render(() =>
        FactoryQueueDialog({
          name: "Inbox alerts",
          identity,
          providers,
          busy: false,
          error: "",
          onClose: vi.fn(),
          onQueue,
          modelOptions,
        }),
      ) as unknown as Node;
    const select = (label: string, value: string) =>
      call(
        elements(render()).find((node) => node.props.labelText === label)?.props as Props,
        "onChange",
        { target: { value } },
      );
    const primary = () =>
      elements(render().props.footer).find((node) => text(node) === "Add to queue")?.props as Props;
    select("Provider", "codex");
    render();
    await settle();
    modelOptions.mockRejectedValueOnce(new Error("offline"));
    select("Model", "two");
    const switchTo = (name: "build" | "verify") =>
      call(
        elements(render()).find((n) => n.props["aria-label"] === "Agent settings")?.props as Props,
        "onChange",
        { name },
      );
    switchTo("verify");
    expect(text(render())).toContain("Loading Build settings");
    expect(primary().disabled).toBe(true);
    await settle();
    expect(primary().disabled).toBe(true);
    expect(elements(render()).find((n) => n.type === ErrorNotice)?.props.message).toContain(
      "Build tab",
    );
    switchTo("build");
    const retry = elements(render()).find((node) => node.props.children === "Retry");
    call(retry?.props as Props, "onClick");
    render();
    await settle();
    expect(primary().disabled).toBe(false);
    const model = { configId: "m", category: "model", value: "two" };
    expect(modelOptions).toHaveBeenLastCalledWith({
      ...identity,
      provider: "codex",
      modelSettings: [model],
    });
    select("Reasoning", "high");
    call(primary(), "onClick");
    expect(onQueue).toHaveBeenLastCalledWith({
      provider: "codex",
      modelSettings: [model, { configId: "effort", category: "thought_level", value: "high" }],
    });
    select("Provider", "claude");
    render();
    await settle();
    call(primary(), "onClick");
    expect(onQueue).toHaveBeenLastCalledWith({ provider: "claude" });
  });

  it("loads task queue defaults before submission and retries a failed read", async () => {
    const readFactory = vi
      .fn()
      .mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValue({
        settings: {
          ...FACTORY_DEFAULT_SETTINGS,
          verification: {
            ...FACTORY_DEFAULT_SETTINGS.verification,
            skipIndependentVerification: true,
          },
        },
      });
    const render = () =>
      harness().render(() =>
        FactoryQueueDialog({
          name: "Inbox alerts",
          identity,
          providers,
          readFactory,
          busy: false,
          error: "",
          onClose: vi.fn(),
          onQueue: vi.fn(),
        }),
      ) as unknown as Node;
    const submit = () =>
      elements(render().props.footer).find((n) => text(n) === "Add to queue")?.props;
    expect(submit()?.disabled).toBe(true);
    await settle();
    expect(submit()?.disabled).toBe(true);
    call(
      elements(render()).find((n) => n.props.onClick && text(n) === "Retry")?.props as Props,
      "onClick",
    );
    render();
    await settle();
    expect(readFactory).toHaveBeenCalledTimes(2);
    expect(submit()?.disabled).toBe(false);
    expect(elements(render()).some((n) => n.props["aria-label"] === "Agent settings")).toBe(false);
    expect(elements(render()).some((n) => n.props.labelText === "Provider")).toBe(true);
  });

  it("offers the saved verifier or an independent model and reasoning level, including on the same provider", async () => {
    const onQueue = vi.fn();
    const modelOptions = vi.fn(async () => [
      {
        id: "m",
        category: "model" as const,
        name: "Model",
        currentValue: "one",
        options: ["one", "two"].map((value) => ({ value, name: value })),
      },
      {
        id: "effort",
        category: "thought_level" as const,
        name: "Reasoning",
        currentValue: "low",
        options: [{ value: "high", name: "High" }],
      },
    ]);
    const model = (value: string) => ({ configId: "m", category: "model" as const, value });
    const verifier = { provider: "claude", modelSettings: [model("two")] };
    const settings = {
      ...FACTORY_DEFAULT_SETTINGS,
      verification: { ...FACTORY_DEFAULT_SETTINGS.verification, verifier },
    };
    const render = () =>
      harness().render(() =>
        FactoryQueueDialog({
          name: "Inbox alerts",
          identity,
          providers,
          approve: true,
          busy: false,
          error: "",
          onClose: vi.fn(),
          onQueue,
          modelOptions,
          settings,
        }),
      ) as unknown as Node;
    const field = (label: string) =>
      elements(render()).find((n) => n.props.labelText === label)?.props;
    const choose = async (label: string, value: string) => {
      call(field(label) as Props, "onChange", { target: { value } });
      render();
      await settle();
    };
    const submit = () =>
      call(
        elements(render().props.footer).find((n) => text(n) === "Approve and queue")
          ?.props as Props,
        "onClick",
      );
    const switcher = () =>
      elements(render()).find((n) => n.props["aria-label"] === "Agent settings")?.props;
    const switchTo = (name: "build" | "verify") => call(switcher() as Props, "onChange", { name });
    const labels = () =>
      elements(render())
        .map((n) => n.props.labelText)
        .filter(Boolean);
    expect(switcher()?.selectedIndex).toBe(0);
    expect(labels()).toEqual(["Provider"]);
    expect(field("Provider")).not.toHaveProperty("helperText");
    submit();
    expect(onQueue).toHaveBeenLastCalledWith({});
    await choose("Provider", "codex");
    await choose("Model", "one");
    expect(labels()).toEqual(["Provider", "Model", "Reasoning"]);
    switchTo("verify");
    expect(switcher()?.selectedIndex).toBe(1);
    expect(field("Provider")?.value).toBe("");
    expect(field("Provider")).not.toHaveProperty("helperText");
    await choose("Provider", "codex");
    await choose("Model", "two");
    await choose("Reasoning", "high");
    expect(labels()).toEqual(["Provider", "Model", "Reasoning"]);
    switchTo("build");
    expect(field("Model")?.value).toBe("one");
    expect(field("Reasoning")?.value).toBe("");
    switchTo("verify");
    expect(field("Model")?.value).toBe("two");
    expect(field("Reasoning")?.value).toBe("high");
    submit();
    const worker = { provider: "codex", modelSettings: [model("one")] };
    expect(onQueue).toHaveBeenLastCalledWith({
      ...worker,
      verifier: {
        provider: "codex",
        modelSettings: [
          model("two"),
          { configId: "effort", category: "thought_level", value: "high" },
        ],
      },
    });
    await choose("Provider", "claude");
    submit();
    expect(onQueue).toHaveBeenLastCalledWith({ ...worker, verifier: { provider: "claude" } });
    await choose("Provider", "");
    submit();
    expect(onQueue).toHaveBeenLastCalledWith(worker);
    await choose("Provider", "claude");
    settings.verification.skipIndependentVerification = true;
    expect(switcher()).toBeUndefined();
    expect(field("Model")?.value).toBe("one");
    submit();
    expect(onQueue).toHaveBeenLastCalledWith(worker);
  });

  it("queues with the provider chosen, or with none for the Factory's", () => {
    const onQueue = vi.fn();
    const onClose = vi.fn();
    const render = () =>
      harness().render(() =>
        FactoryQueueDialog({
          identity,
          name: "Write docs",
          providers,
          busy: false,
          error: "",
          onClose,
          onQueue,
        }),
      ) as unknown as Node;
    const buttons = () => elements((render().props as Props).footer);
    const primary = () => buttons().find((node) => text(node) === "Add to queue")?.props as Props;
    call(primary(), "onClick");
    expect(onQueue).toHaveBeenLastCalledWith({});
    const select = elements(render()).find((node) => node.props.labelText === "Provider");
    call(select?.props as Props, "onChange", { target: { value: "codex" } });
    call(primary(), "onClick");
    expect(onQueue).toHaveBeenLastCalledWith({ provider: "codex" });
    call(buttons().find((node) => text(node) === "Cancel")?.props as Props, "onClick");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows why the last try failed", () => {
    const tree = harness().render(() =>
      FactoryQueueDialog({
        identity,
        name: "Write docs",
        providers,
        busy: false,
        error: "Codex is not connected.",
        onClose() {},
        onQueue() {},
      }),
    );
    expect(elements(tree).find((node) => node.type === ErrorNotice)?.props).toMatchObject({
      message: "Codex is not connected.",
    });
  });
});
