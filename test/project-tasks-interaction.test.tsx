import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PROJECT_TASK_COLUMNS,
  type ProjectTask,
  type Snapshot,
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
import { ProjectTaskBoard } from "../src/renderer/plugins/tasks/project-task-board.js";
import { ProjectTaskColumnDialog } from "../src/renderer/plugins/tasks/project-task-column-dialog.js";
import { ProjectTaskDetails } from "../src/renderer/plugins/tasks/project-task-details.js";
import { ProjectTaskDialog } from "../src/renderer/plugins/tasks/project-task-dialog.js";
import { ProjectTaskList } from "../src/renderer/plugins/tasks/project-task-list.js";
import {
  columnActions,
  emptyTaskDraft,
  TASK_DRAG_TYPE,
  TASK_VIEW_STORAGE_KEY,
  type TaskAction,
  type TaskDraft,
  taskActions,
} from "../src/renderer/plugins/tasks/project-tasks-model.js";
import { ProjectTasksPage } from "../src/renderer/plugins/tasks/project-tasks-page.js";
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
      children?: FakeElement[];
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
  querySelectorAll() {
    return this.options.children ?? [];
  }
  querySelector() {
    return this.options.children?.[0] ?? null;
  }
}

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = (overrides: Partial<ProjectTask> = {}): ProjectTask => ({
  id: uuid(1),
  name: "Write docs",
  description: "",
  status: "backlog",
  tags: [],
  position: 0,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...overrides,
});
const columns = DEFAULT_PROJECT_TASK_COLUMNS;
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

describe("board interaction", () => {
  const first = task();
  const second = task({ id: uuid(2), name: "Ship", position: 1 });
  function setup(tasks = [first, second], options: { busy?: boolean } = {}) {
    const onPlace = vi.fn();
    const onOpen = vi.fn();
    const edit = vi.fn();
    const state = { busy: options.busy ?? false };
    const cards = new Map<string, FakeElement>();
    const root = new FakeElement();
    let tree: unknown;
    const render = () => {
      tree = harness().render(
        () =>
          ProjectTaskBoard({
            columns,
            tasks,
            active: true,
            busy: state.busy,
            actions: (entry, column) =>
              taskActions(
                entry,
                state.busy,
                { close() {}, edit, place: onPlace, remove() {} },
                columns,
                column,
              ),
            columnActions: (column) =>
              columnActions(column, columns, state.busy, {
                rename() {},
                place() {},
                remove() {},
              }),
            addColumnDisabled: false,
            onAddColumn() {},
            onPlace,
            onOpen,
          }),
        (output) => {
          (elements(output)[0]?.props.ref as { current: unknown }).current = root;
        },
      );
      return all();
    };
    const all = () => elements(tree);
    const card = (id: string) => {
      const props = all().find((node) => node.props["data-task-id"] === id)?.props;
      if (!props) throw new Error(`Missing card ${id}`);
      const element = cards.get(id) ?? new FakeElement({ rect: { top: 0, height: 48 } });
      cards.set(id, element);
      return { props, element };
    };
    const column = (status: string) => {
      const props = all().find((node) => node.props["data-status"] === status)?.props;
      if (!props) throw new Error(`Missing column ${status}`);
      return props;
    };
    render();
    return { onPlace, onOpen, edit, state, root, render, all, card, column };
  }

  it("opens details on a completed click on the card, not from its controls or after a drag", () => {
    const board = setup();
    const { props, element } = board.card(first.id);
    call(props, "onClick", { target: element, currentTarget: element });
    expect(board.onOpen).toHaveBeenCalledWith(first, false);

    // The More actions button, and menu items rendered outside the card, do not open it.
    board.onOpen.mockClear();
    const button = new FakeElement({ control: true, parent: element });
    call(props, "onClick", { target: button, currentTarget: element });
    call(props, "onClick", { target: new FakeElement(), currentTarget: element });
    call(props, "onClick", { target: null, currentTarget: element });
    expect(board.onOpen).not.toHaveBeenCalled();

    // A press that turns into a drag swallows the click that follows; the next click opens.
    call(props, "onPointerDown");
    call(props, "onDragStart", {
      currentTarget: element,
      dataTransfer: { setData: vi.fn(), effectAllowed: "" },
    });
    call(props, "onClick", { target: element, currentTarget: element });
    expect(board.onOpen).not.toHaveBeenCalled();
    call(props, "onPointerDown");
    call(props, "onClick", { target: element, currentTarget: element });
    expect(board.onOpen).toHaveBeenCalledWith(first, false);
  });

  it("opens details on Enter on the card and ignores keys from the open menu", () => {
    const board = setup();
    const { props, element } = board.card(first.id);
    const enter = event({ key: "Enter", altKey: false, target: element, currentTarget: element });
    call(props, "onKeyDown", enter);
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(board.onOpen).toHaveBeenCalledWith(first, true);

    // Enter on the card's button belongs to the button; keys from the menu outside are ignored.
    board.onOpen.mockClear();
    const button = new FakeElement({ control: true, parent: element });
    call(props, "onKeyDown", event({ key: "Enter", target: button, currentTarget: element }));
    const outside = event({
      key: "ArrowDown",
      altKey: true,
      target: new FakeElement(),
      currentTarget: element,
    });
    call(props, "onKeyDown", outside);
    expect(board.onOpen).not.toHaveBeenCalled();
    expect(outside.preventDefault).not.toHaveBeenCalled();
    expect(board.onPlace).not.toHaveBeenCalled();
  });

  it("reorders with Alt+Arrow keys and keeps the moved card focused until the save settles", () => {
    const board = setup();
    const target = new FakeElement();
    board.root.querySelector = () => target;
    const { props, element } = board.card(first.id);
    const down = event({ key: "ArrowDown", altKey: true, target: element, currentTarget: element });
    call(props, "onKeyDown", down);
    expect(down.preventDefault).toHaveBeenCalled();
    expect(board.onPlace).toHaveBeenCalledWith(first, "backlog", 1);

    // While the save is pending the card keeps focus on every render, then focus is released.
    board.state.busy = true;
    board.render();
    expect(target.focus).toHaveBeenCalledTimes(1);
    board.state.busy = false;
    board.render();
    expect(target.focus).toHaveBeenCalledTimes(2);
    board.render();
    expect(target.focus).toHaveBeenCalledTimes(2);

    // Alt+Right moves to the top of the next column; Alt+Up at the top edge stays put.
    call(
      props,
      "onKeyDown",
      event({ key: "ArrowRight", altKey: true, target: element, currentTarget: element }),
    );
    expect(board.onPlace).toHaveBeenLastCalledWith(first, "ready", 0);
    board.onPlace.mockClear();
    const edge = event({ key: "ArrowUp", altKey: true, target: element, currentTarget: element });
    call(props, "onKeyDown", edge);
    expect(edge.preventDefault).toHaveBeenCalled();
    expect(board.onPlace).not.toHaveBeenCalled();

    // Plain arrows do nothing.
    const plain = event({
      key: "ArrowDown",
      altKey: false,
      target: element,
      currentTarget: element,
    });
    call(props, "onKeyDown", plain);
    expect(plain.preventDefault).not.toHaveBeenCalled();
    expect(board.onPlace).not.toHaveBeenCalled();
  });

  it("does not move cards by keyboard while a write is pending", () => {
    const board = setup([first, second], { busy: true });
    const { props, element } = board.card(first.id);
    const down = event({ key: "ArrowDown", altKey: true, target: element, currentTarget: element });
    call(props, "onKeyDown", down);
    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(board.onPlace).not.toHaveBeenCalled();
  });

  it("keeps the card focused after a menu move but not after other menu actions", () => {
    const board = setup();
    const target = new FakeElement();
    board.root.querySelector = () => target;
    const menu = board
      .all()
      .find(
        (node) =>
          node.type === DropdownMenu && node.props.label === `More actions for ${first.name}`,
      );
    const groups = menu?.props.groups as TaskAction[][];
    const actions = groups.flat();
    const edit = actions.find((action) => action.label === "Edit");
    edit?.run();
    expect(board.edit).toHaveBeenCalledWith(first);
    board.render();
    expect(target.focus).not.toHaveBeenCalled();

    const moveDown = actions.find((action) => action.label === "Move down");
    expect(moveDown?.places).toBe(true);
    moveDown?.run();
    expect(board.onPlace).toHaveBeenCalledWith(first, "backlog", 1);
    board.render();
    expect(target.focus).toHaveBeenCalledTimes(1);
  });

  it("shows a placeholder where a dragged card would land and places it on drop", () => {
    const board = setup();
    const { props, element } = board.card(first.id);
    const dataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: "",
      dropEffect: "",
      types: [TASK_DRAG_TYPE],
      setData(type: string, value: string) {
        this.data[type] = value;
      },
      getData(type: string) {
        return this.data[type] ?? "";
      },
    };
    call(props, "onDragStart", { currentTarget: element, dataTransfer });
    expect(dataTransfer.data[TASK_DRAG_TYPE]).toBe(first.id);
    expect(dataTransfer.effectAllowed).toBe("move");
    board.render();
    expect(board.card(first.id).props.className).toContain("project-task-card-dragging");

    // Over the Ready column, below its only card: the placeholder goes after it.
    const cards: FakeElement[] = [];
    const ready = new FakeElement({ children: cards });
    const readyCard = Object.assign(
      new FakeElement({ parent: ready, rect: { top: 0, height: 40 } }),
      {
        dataset: { taskId: uuid(9) },
      },
    );
    cards.push(readyCard);
    const over = event({ dataTransfer, clientY: 100, currentTarget: ready });
    call(board.column("ready"), "onDragOver", over);
    expect(over.preventDefault).toHaveBeenCalled();
    expect(dataTransfer.dropEffect).toBe("move");
    let placeholder = board
      .render()
      .find((node) => node.props.className === "project-task-card-placeholder");
    // The placeholder takes the dragged card's height.
    expect(placeholder?.props.style).toEqual({ blockSize: 48 });
    // The same slot again changes nothing.
    call(
      board.column("ready"),
      "onDragOver",
      event({ dataTransfer, clientY: 100, currentTarget: ready }),
    );

    // Leaving for an element outside the column hides it; moving within the column does not.
    call(board.column("ready"), "onDragLeave", { currentTarget: ready, relatedTarget: readyCard });
    placeholder = board
      .render()
      .find((node) => node.props.className === "project-task-card-placeholder");
    expect(placeholder).toBeDefined();
    call(board.column("ready"), "onDragLeave", { currentTarget: ready, relatedTarget: null });
    placeholder = board
      .render()
      .find((node) => node.props.className === "project-task-card-placeholder");
    expect(placeholder).toBeUndefined();

    // Other drags are not accepted.
    const foreign = event({
      dataTransfer: { types: ["text/plain"] },
      clientY: 0,
      currentTarget: ready,
    });
    call(board.column("ready"), "onDragOver", foreign);
    expect(foreign.preventDefault).not.toHaveBeenCalled();

    const drop = event({ dataTransfer, clientY: 100, currentTarget: ready });
    call(board.column("ready"), "onDrop", drop);
    expect(drop.preventDefault).toHaveBeenCalled();
    expect(board.onPlace).toHaveBeenCalledWith(first, "ready", 1);
    expect(board.render().some((node) => String(node.props.className).includes("dragging"))).toBe(
      false,
    );

    // A drop that carries no known task is ignored.
    board.onPlace.mockClear();
    const unknown = event({
      dataTransfer: { getData: () => "" },
      clientY: 0,
      currentTarget: ready,
    });
    call(board.column("ready"), "onDrop", unknown);
    expect(unknown.preventDefault).not.toHaveBeenCalled();
    expect(board.onPlace).not.toHaveBeenCalled();

    // Ending a drag anywhere clears it.
    call(board.card(first.id).props, "onDragStart", { currentTarget: element, dataTransfer });
    board.render();
    call(board.card(first.id).props, "onDragEnd");
    expect(board.render().some((node) => String(node.props.className).includes("dragging"))).toBe(
      false,
    );
  });
});

describe("details panel interaction", () => {
  function setup(focusOnOpen: boolean) {
    const onEdit = vi.fn();
    const onClose = vi.fn();
    const title = new FakeElement();
    const shown = task({ description: "Notes" });
    const tree = harness().render(
      () => ProjectTaskDetails({ task: shown, column: "Backlog", focusOnOpen, onEdit, onClose }),
      (output) => {
        const heading = elements(output).find((node) => node.type === "h2");
        (heading?.props.ref as { current: unknown }).current = title;
      },
    );
    return { tree: elements(tree), onEdit, onClose, title, shown };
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

  it("leaves focus alone after a click and opens the editor from Edit", () => {
    const panel = setup(false);
    expect(panel.title.focus).not.toHaveBeenCalled();
    const edit = panel.tree.find((node) => node.props.children === "Edit");
    call(edit?.props as Props, "onClick");
    expect(panel.onEdit).toHaveBeenCalledWith(panel.shown);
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
            columns,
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

describe("page details wiring", () => {
  const first = task();
  const second = task({ id: uuid(2), name: "Ship", position: 1 });
  function setup(view: "board" | "list") {
    stored[TASK_VIEW_STORAGE_KEY] = view;
    const board = { columns: [...columns], tasks: [first, second] };
    const api = {
      projectTasks: vi.fn(async () => board),
      placeProjectTask: vi.fn(async () => undefined),
      saveProjectTask: vi.fn(),
      deleteProjectTask: vi.fn(async () => undefined),
      saveProjectTaskColumn: vi.fn(async () => ({
        ...board,
        columns: [...columns, { id: uuid(70), name: "QA" }],
      })),
      placeProjectTaskColumn: vi.fn(async () => board),
      deleteProjectTaskColumn: vi.fn(async () => board),
    };
    const snapshot = {
      databaseEpoch: 1,
      pluginRevisions: { tasks: 0 },
      openProjects: [
        {
          id: uuid(10),
          knownId: uuid(10),
          path: "/code/app",
          active: true,
          chatIds: [],
          workerIds: [],
        },
      ],
      projects: [{ id: uuid(10), path: "/code/app", openedAt: "2026-12-01T00:00:00.000Z" }],
    } as unknown as Snapshot;
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectTasksPage({
            api: api as unknown as ProjectTasksApi,
            snapshot,
            active: true,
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
    const find = (type: unknown) => tree.find((node) => node.type === type)?.props as Props;
    const panel = () =>
      find(ProjectTaskDetails) as { task: ProjectTask; focusOnOpen: boolean } | undefined;
    return { api, render, find, panel };
  }

  it("opens the board's task in the panel and returns focus to the opener on close", async () => {
    const page = setup("board");
    page.render();
    await settle();
    page.render();
    const opener = new FakeElement();
    active = opener;
    call(page.find(ProjectTaskBoard), "onOpen", first, true);
    page.render();
    expect(page.panel()).toMatchObject({ task: first, focusOnOpen: true });

    call(page.panel() as Props, "onClose");
    page.render();
    expect(page.panel()).toBeUndefined();
    expect(opener.focus).toHaveBeenCalledTimes(1);

    // A detached opener falls back to the task's card or row.
    const card = new FakeElement();
    found = card;
    opener.isConnected = false;
    call(page.find(ProjectTaskBoard), "onOpen", second);
    page.render();
    expect(page.panel()).toMatchObject({ task: second, focusOnOpen: false });
    call(page.panel() as Props, "onClose");
    expect(card.focus).toHaveBeenCalledTimes(1);
    expect(opener.focus).toHaveBeenCalledTimes(1);

    // Placing from the board saves through the session.
    page.render();
    call(page.find(ProjectTaskBoard), "onPlace", first, "ready", 0);
    expect(page.api.placeProjectTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: first.id, status: "ready", index: 0 }),
    );
    await settle();
  });

  it("opens the list's task on row click and on Enter, and offers the row menu", async () => {
    const page = setup("list");
    page.render();
    await settle();
    page.render();
    const list = () => page.find(ProjectTaskList);
    call(list(), "onSelect", second.id);
    page.render();
    expect(list().selected).toBe(second.id);
    expect(page.panel()).toMatchObject({ task: second, focusOnOpen: false });

    call(list(), "onActivate", first.id);
    page.render();
    expect(list().selected).toBe(first.id);
    expect(page.panel()).toMatchObject({ task: first, focusOnOpen: true });

    // Unknown ids select without opening anything new.
    call(list(), "onSelect", uuid(99));
    call(list(), "onActivate", uuid(99));
    page.render();
    expect(page.panel()).toMatchObject({ task: first });

    call(list(), "onActions", second.id, { x: 1, y: 2, width: 3, height: 4 });
    page.render();
    const menu = page.find(AnchoredMenu);
    expect(menu.label).toBe(`More actions for ${second.name}`);
    const labels = (menu.groups as TaskAction[][]).flat().map((action) => action.label);
    // The list has no column order to reorder within.
    expect(labels).not.toContain("Move up");
    expect(labels).toContain("Move to Ready");

    // Delete closes the menu and deletes through the session.
    const remove = (menu.groups as TaskAction[][])
      .flat()
      .find((action) => action.label === "Delete");
    remove?.run();
    page.render();
    expect(page.find(AnchoredMenu)).toBeUndefined();
    expect(page.api.deleteProjectTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: second.id }),
    );
    await settle();

    // New task from the list opens the editor.
    page.render();
    call(list(), "onAdd");
    page.render();
    expect(page.find(ProjectTaskDialog)).toBeDefined();
  });

  it("adds and renames columns from the board and moves or deletes them from a column menu", async () => {
    const page = setup("board");
    page.render();
    await settle();
    page.render();
    call(page.find(ProjectTaskBoard), "onAddColumn");
    page.render();
    const dialog = () => page.find(ProjectTaskColumnDialog);
    expect(dialog()).toMatchObject({ column: undefined });
    call(dialog(), "onSave", "QA");
    expect(page.api.saveProjectTaskColumn).toHaveBeenCalledWith(
      expect.objectContaining({ name: "QA" }),
    );
    await settle();
    page.render();
    expect(dialog()).toBeUndefined();
    expect(page.find(ProjectTaskBoard).columns).toHaveLength(5);

    const menu = (name: string) => {
      const column = (page.find(ProjectTaskBoard).columns as { name: string }[]).find(
        (entry) => entry.name === name,
      );
      return (call(page.find(ProjectTaskBoard), "columnActions", column) as TaskAction[][]).flat();
    };
    menu("Ready")
      .find((action) => action.label === "Rename")
      ?.run();
    page.render();
    expect(dialog()).toMatchObject({ column: { id: "ready", name: "Ready" } });
    call(dialog(), "onClose");
    page.render();
    expect(dialog()).toBeUndefined();

    menu("Ready")
      .find((action) => action.label === "Move right")
      ?.run();
    expect(page.api.placeProjectTaskColumn).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ready", index: 2 }),
    );
    await settle();
    page.render();
    menu("Done")
      .find((action) => action.label === "Delete")
      ?.run();
    expect(page.api.deleteProjectTaskColumn).toHaveBeenCalledWith(
      expect.objectContaining({ id: "done" }),
    );
    await settle();
  });
});

describe("every project's tasks in the list", () => {
  const app = uuid(10);
  const api = uuid(11);
  const mine = task();
  const theirs = task({ id: uuid(2), name: "Ship API" });
  function setup(allTasks?: () => Promise<unknown>) {
    stored[TASK_VIEW_STORAGE_KEY] = "list";
    const boards = [
      { projectId: api, columns: [...columns], tasks: [theirs] },
      { projectId: app, columns: [...columns], tasks: [mine] },
    ];
    const client = {
      projectTasks: vi.fn(async () => ({ columns: [...columns], tasks: [mine] })),
      allProjectTasks: vi.fn(allTasks ?? (async () => ({ boards, omitted: 1 }))),
      placeProjectTask: vi.fn(),
      saveProjectTask: vi.fn(async () => ({ columns: [...columns], tasks: [theirs] })),
      deleteProjectTask: vi.fn(async () => ({ columns: [...columns], tasks: [] })),
      saveProjectTaskColumn: vi.fn(),
      placeProjectTaskColumn: vi.fn(),
      deleteProjectTaskColumn: vi.fn(),
    };
    const loaded = (id: string, path: string, active: boolean) => ({
      id,
      knownId: id,
      path,
      active,
      chatIds: [],
      workerIds: [],
    });
    const snapshot = {
      databaseEpoch: 1,
      pluginRevisions: { tasks: 0 },
      openProjects: [loaded(app, "/code/app", true), loaded(api, "/code/api", false)],
      projects: [
        { id: app, path: "/code/app", openedAt: "2026-12-01T00:00:00.000Z" },
        { id: api, path: "/code/api", openedAt: "2026-12-01T00:00:00.000Z" },
      ],
    } as unknown as Snapshot;
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectTasksPage({
            api: client as unknown as ProjectTasksApi,
            snapshot,
            active: true,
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
    call(dialog(), "onSave", { ...emptyTaskDraft("backlog"), name: "Docs for API" });
    await settle();
    expect(page.client.saveProjectTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: api, name: "Docs for API" }),
    );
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

describe("Factory on the board", () => {
  const first = task();
  const factoryColumns = [
    ...columns,
    { id: "factory-spec", name: "Spec" },
    { id: "factory-queued", name: "Queued" },
  ];
  const board = {
    columns: factoryColumns,
    tasks: [first],
    locked: ["factory-spec", "factory-queued"],
  };
  function setup(withFactory = true) {
    stored[TASK_VIEW_STORAGE_KEY] = "board";
    const api = { projectTasks: vi.fn(async () => board) };
    const factory = {
      startSpec: vi.fn(async () => ({ specId: uuid(50) })),
      openSpecs: vi.fn(),
    };
    const snapshot = {
      databaseEpoch: 1,
      pluginRevisions: { tasks: 0 },
      openProjects: [
        {
          id: uuid(10),
          knownId: uuid(10),
          path: "/code/app",
          active: true,
          chatIds: [],
          workerIds: [],
        },
      ],
      projects: [{ id: uuid(10), path: "/code/app", openedAt: "2026-12-01T00:00:00.000Z" }],
    } as unknown as Snapshot;
    let tree: Node[] = [];
    const render = () => {
      tree = elements(
        harness().render(() =>
          ProjectTasksPage({
            api: api as unknown as ProjectTasksApi,
            snapshot,
            active: true,
            factory: withFactory ? factory : undefined,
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
    const find = (type: unknown) => tree.find((node) => node.type === type)?.props as Props;
    const menu = () =>
      (call(find(ProjectTaskBoard), "actions", first, [first]) as TaskAction[][]).flat();
    return { api, factory, render, find, menu };
  }

  it("starts a task's spec from its menu and then shows Specs", async () => {
    const page = setup();
    page.render();
    await settle();
    page.render();
    page
      .menu()
      .find((action) => action.label === "Write spec")
      ?.run();
    expect(page.factory.startSpec).toHaveBeenCalledWith({
      projectId: uuid(10),
      databaseEpoch: 1,
      taskId: first.id,
    });
    await settle();
    expect(page.factory.openSpecs).toHaveBeenCalledExactlyOnceWith({
      project: uuid(10),
      specId: uuid(50),
    });
    expect(page.api.projectTasks).toHaveBeenCalledTimes(2);
  });

  it("stays on the board when the spec cannot be started", async () => {
    const page = setup();
    page.factory.startSpec.mockRejectedValue(new Error("Turn on the Factory first."));
    page.render();
    await settle();
    page.render();
    page
      .menu()
      .find((action) => action.label === "Write spec")
      ?.run();
    await settle();
    expect(page.factory.openSpecs).not.toHaveBeenCalled();
  });

  it("locks the Factory columns and offers only the others for a new task", async () => {
    const page = setup(false);
    page.render();
    await settle();
    page.render();
    // Without the Factory plugin there is no Write spec, and no move into its columns.
    expect(page.menu().map((action) => action.label)).toEqual([
      "Edit",
      "Move up",
      "Move down",
      "Move to top",
      "Move to bottom",
      "Move to Ready",
      "Move to In-Progress",
      "Move to Done",
      "Delete",
    ]);
    const spec = factoryColumns[4];
    const disabled = (call(page.find(ProjectTaskBoard), "columnActions", spec) as TaskAction[][])
      .flat()
      .filter((action) => action.disabled)
      .map((action) => action.label);
    expect(disabled).toEqual(["Rename", "Delete"]);
    page
      .menu()
      .find((action) => action.label === "Edit")
      ?.run();
    page.render();
    expect(
      (page.find(ProjectTaskDialog).columns as { id: string }[]).map((column) => column.id),
    ).toEqual(["backlog", "ready", "in-progress", "done"]);
  });
});
