import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Choice } from "../bridge/index.js";
import HostPicker, { HostPickerView, PickerTree, revealTreeNode } from "./host-picker.js";
import {
  type PickerKind,
  PickerModel,
  type PickerNode,
  type PickerState,
} from "./host-picker-model.js";

type Props = Record<string, unknown>;
/** Every element in a rendered tree, following element-valued props such as a modal footer. */
function elements(node: unknown, found: ReactElement<Props>[] = []): ReactElement<Props>[] {
  if (Array.isArray(node)) for (const child of node) elements(child, found);
  else if (isValidElement<Props>(node)) {
    found.push(node);
    for (const value of Object.values(node.props)) elements(value, found);
  }
  return found;
}
const byText = (tree: unknown, text: string) =>
  elements(tree).find((element) => {
    const children = element.props.children;
    return children === text || (Array.isArray(children) && children.includes(text));
  });
/** Calls an element's handler prop, failing loudly if the element or handler is missing. */
function fire(element: ReactElement<Props> | undefined, prop: string, ...args: unknown[]) {
  const handler = element?.props[prop];
  if (typeof handler !== "function") throw new Error(`No ${prop} handler`);
  return handler(...args);
}
const event = (extra: Props = {}) => ({
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
  key: "Enter",
  ...extra,
});

const dir = (id: string, name: string, extra: Partial<Choice> = {}): Choice => ({
  id,
  name,
  directory: true,
  ...extra,
});
const nodes: PickerNode[] = [
  {
    entry: dir("root", "/home/ann"),
    children: [
      { entry: dir("api", "api", { isGitRepo: true }) },
      { entry: dir("warn", "secrets", { restriction: "warn", restrictionReason: "Credentials" }) },
      { entry: dir("blocked", ".git", { restriction: "blocked" }) },
      { entry: { id: "db", name: "work.sqlite", directory: false } },
      { entry: dir("empty", "empty"), children: [] },
    ],
    more: 200,
  },
];
const baseState = (change: Partial<PickerState> = {}): PickerState => ({
  nodes,
  expanded: new Set(["root"]),
  selected: undefined,
  loading: false,
  failure: "",
  working: false,
  folderName: null,
  folderTouched: false,
  filename: "code60.sqlite",
  confirming: false,
  showAnswerError: false,
  reveal: undefined,
  ...change,
});

function view(picker: PickerKind, state: PickerState, busy = false, error = "") {
  const model = new PickerModel(picker, vi.fn());
  for (const method of [
    "choose",
    "openNameEditor",
    "closeNameEditor",
    "createFolder",
    "setFolderName",
    "setFilename",
    "toggle",
    "select",
    "loadChildren",
    "submit",
    "start",
    "cancelConfirmation",
    "confirm",
  ] as const)
    vi.spyOn(model, method).mockImplementation((() => Promise.resolve()) as never);
  const answer = vi.fn(async () => {});
  const props = { picker, title: "Choose", state, model, busy, error, answer };
  return {
    model,
    answer,
    tree: HostPickerView(props),
    html: renderToStaticMarkup(<HostPickerView {...props} />),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("HostPickerView", () => {
  it("shows loading, empty and failed listings, with Retry only when nothing loaded", () => {
    expect(view("folder", baseState({ loading: true, nodes: [] })).html).toContain(
      "Loading folders…",
    );
    const empty = view("folder", baseState({ nodes: [], failure: "offline" }));
    expect(empty.html).toContain("No folders available.");
    expect(empty.html).toContain("offline");
    fire(byText(empty.tree, "Retry"), "onClick");
    expect(empty.model.start).toHaveBeenCalled();
    expect(view("folder", baseState({ failure: "denied" })).html).not.toContain("Retry");
  });

  it("names the selected folder with its path, and the repository rule", () => {
    const folder = view("folder", baseState({ selected: "api" }));
    expect(folder.html).toContain("Selected folder");
    expect(folder.html).toContain("/home/ann/api");
    expect(
      view("folder", baseState({ selected: "root" })).html.match(/\/home\/ann/g)?.length,
    ).toBeGreaterThan(0);
    const repository = view("repository", baseState({ selected: "empty" }));
    expect(repository.html).toContain("Not a Git repository");
    expect(repository.html).toContain("Choose repository");
    expect(repository.html).not.toContain("New folder");
    const database = view("database-open", baseState({ selected: "db" }));
    expect(database.html).toContain("Selected database");
    expect(database.html).toContain("Open");
  });

  it("wires Cancel, Choose and New folder to the model", () => {
    const { tree, model, answer } = view("folder", baseState({ selected: "api" }));
    const all = elements(tree);
    fire(all[0], "onClose");
    fire(byText(tree, "Cancel"), "onClick");
    expect(answer).toHaveBeenCalledWith(false);
    fire(byText(tree, "Choose folder"), "onClick");
    expect(model.choose).toHaveBeenCalledWith(answer, false);
    fire(byText(tree, "New folder"), "onClick");
    expect(model.openNameEditor).toHaveBeenCalled();
  });

  it("drives the New folder field: typing, Escape, Cancel and Create", () => {
    const { tree, model, html } = view(
      "folder",
      baseState({ selected: "api", folderName: "a/b", folderTouched: true }),
    );
    expect(html).toContain("Enter a name without slashes.");
    const form = elements(tree).find((element) => element.props.className === "picker-name-form");
    fire(form, "onKeyDown", event({ key: "Enter" }));
    expect(model.closeNameEditor).not.toHaveBeenCalled();
    fire(form, "onKeyDown", event({ key: "Escape" }));
    expect(model.closeNameEditor).toHaveBeenCalledOnce();
    fire(form, "onSubmit", event());
    expect(model.createFolder).toHaveBeenCalledWith(false);
    const input = elements(tree).find((element) => element.props.labelText === "New folder name");
    fire(input, "onChange", { target: { value: "fresh" } });
    expect(model.setFolderName).toHaveBeenCalledWith("fresh");
    const cancel = elements(form).find((element) => element.props.children === "Cancel");
    fire(cancel, "onClick");
    expect(model.closeNameEditor).toHaveBeenCalledTimes(2);
    const locked = view("folder", baseState({ folderName: "x", working: true }));
    const lockedForm = elements(locked.tree).find(
      (element) => element.props.className === "picker-name-form",
    );
    fire(lockedForm, "onKeyDown", event({ key: "Escape" }));
    expect(locked.model.closeNameEditor).not.toHaveBeenCalled();
  });

  it("submits a new database's filename and shows answer errors", () => {
    const { tree, model, answer, html } = view(
      "database-create",
      baseState({ selected: "root", filename: "bad/name", showAnswerError: true }),
      false,
      "Already exists",
    );
    expect(html).toContain("Database filename");
    expect(html).toContain("Already exists");
    const form = elements(tree).find((element) => element.props.className === "picker-filename");
    fire(form, "onSubmit", event());
    expect(model.submit).toHaveBeenCalledWith(answer, false);
    const input = elements(tree).find((element) => element.props.labelText === "Database filename");
    fire(input, "onChange", { target: { value: "work.sqlite" } });
    expect(model.setFilename).toHaveBeenCalledWith("work.sqlite");
  });

  it("asks before opening a restricted folder", () => {
    const { tree, model, answer, html } = view(
      "folder",
      baseState({ selected: "warn", confirming: true }),
    );
    expect(html).toContain("Open this folder?");
    expect(html).toContain("Credentials");
    const confirmation = elements(tree).find(
      (element) => element.props.title === "Open this folder?",
    );
    fire(confirmation, "onClose");
    const parts = elements(confirmation?.props.footer);
    fire(
      parts.find((element) => element.props.children === "Cancel"),
      "onClick",
    );
    expect(model.cancelConfirmation).toHaveBeenCalledTimes(2);
    fire(
      parts.find((element) => element.props.children === "Open folder"),
      "onClick",
    );
    expect(model.confirm).toHaveBeenCalledWith(answer, false);
    const repository = view("repository", baseState({ selected: "api", confirming: true }));
    expect(repository.html).toContain("Choose this repository?");
    const plain = view("folder", baseState({ selected: "api", confirming: true }));
    expect(plain.html).toContain("This folder is restricted.");
  });

  it("passes tree events to the model", () => {
    const { tree, model } = view("folder", baseState());
    const pickerTree = elements(tree).find((element) => element.type === PickerTree);
    const props = pickerTree?.props as Parameters<typeof PickerTree>[0];
    props.onToggle("root", false);
    props.onSelect("api");
    props.onMore("root", 200);
    expect(model.toggle).toHaveBeenCalledWith("root", false);
    expect(model.select).toHaveBeenCalledWith("api", false);
    expect(model.loadChildren).toHaveBeenCalledWith("root", 200);
  });
});

describe("PickerTree", () => {
  it("renders folders, files, Loading and Show more rows, and reports toggles and selection", () => {
    const onToggle = vi.fn();
    const onSelect = vi.fn();
    const onMore = vi.fn();
    const props = {
      nodes,
      expanded: new Set(["root"]),
      selected: "api",
      label: "Folders",
      onToggle,
      onSelect,
      onMore,
    };
    const html = renderToStaticMarkup(<PickerTree {...props} />);
    for (const text of [
      "api",
      "Loading…",
      "Show more",
      "work.sqlite",
      'title="/home/ann"',
      "This location cannot be chosen.",
    ])
      expect(html).toContain(text);
    const tree = PickerTree(props);
    const all = elements(tree);
    const view = all.find((element) => typeof element.props.onActivate === "function");
    fire(view, "onActivate");
    fire(view, "onSelect", ["api"]);
    fire(view, "onSelect", [7]);
    fire(view, "onSelect", undefined);
    expect(onSelect.mock.calls).toEqual([["api"]]);
    const root = all.find((element) => element.props.id === "root");
    fire(root, "onToggle", true);
    expect(onToggle).toHaveBeenCalledWith("root", true);
    const more = all.find((element) => element.props.id === "root:more");
    fire(more, "onSelect");
    expect(onMore).toHaveBeenCalledWith("root", 200);
  });
});

describe("revealTreeNode", () => {
  it("scrolls the row into view and focuses it once rendered", () => {
    const target = { scrollIntoView: vi.fn(), focus: vi.fn() };
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
    vi.stubGlobal("document", { getElementById: vi.fn(() => target) });
    revealTreeNode(undefined);
    expect(target.scrollIntoView).not.toHaveBeenCalled();
    revealTreeNode("api");
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});

describe("HostPicker", () => {
  it("renders a standard folder chooser: a tree, New folder, Cancel and Choose folder", () => {
    const html = renderToStaticMarkup(
      <HostPicker
        session={{ token: "t", generation: 1, controlling: true, version: 1 }}
        interaction={{
          id: "00000000-0000-0000-0000-000000000001",
          kind: "pick",
          picker: "folder",
          title: "Choose folder",
          detail: "Choose a location.",
        }}
        busy={false}
        error=""
        answer={async () => {}}
      />,
    );
    expect(html).toContain("Choose folder");
    expect(html).toContain("New folder");
    expect(html).toContain("Cancel");
    expect(html).toContain("Selected folder");
    expect(html).toContain("None");
    const repository = renderToStaticMarkup(
      <HostPicker
        session={{ token: "t", generation: 1, controlling: true, version: 1 }}
        interaction={{
          id: "00000000-0000-0000-0000-000000000002",
          kind: "pick",
          picker: "repository",
          title: "Choose repository",
          detail: "Choose a location.",
        }}
        busy={false}
        error=""
        answer={async () => {}}
      />,
    );
    expect(repository).toContain("Choose repository");
    expect(repository).toContain("Selected folder");
    expect(repository).not.toContain("New folder");
    for (const gone of [
      "Workspace roots",
      "Manage roots",
      "Open folder",
      "Filter folders",
      "Show hidden folders",
      "Use current folder",
      "auto-approve",
    ])
      expect(html).not.toContain(gone);
  });
});
