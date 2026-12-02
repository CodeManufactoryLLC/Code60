import type { Choice, Choices, Interaction } from "../bridge/index.js";

/** State and rules for the host folder tree. The component only renders and wires events. */

export type PickerKind = NonNullable<Interaction["picker"]>;

export interface HostPickerAnswerOptions {
  disableAutoApprove?: boolean;
  acknowledgeWarning?: boolean;
}

export type PickerAnswer = (
  accepted: boolean,
  choice?: string,
  filename?: string,
  options?: HostPickerAnswerOptions,
) => Promise<void>;

/** One folder or file in the tree. `children` stays undefined until the folder is first opened. */
export interface PickerNode {
  entry: Choice;
  children?: PickerNode[];
  /** Offset of the next page when the folder holds more entries than one listing returns. */
  more?: number | undefined;
}

export type ChooserVisit = {
  directory?: string;
  createDirectory?: string;
  offset?: number;
  rootsView?: true;
};
export type ChooserRequest = (visit: ChooserVisit) => Promise<Choices>;

/** The `/api/chooser` request body for one listing. */
export function chooserBody(id: string, visit: ChooserVisit) {
  return {
    id,
    ...(visit.directory ? { directory: visit.directory } : {}),
    ...(visit.createDirectory ? { createDirectory: visit.createDirectory } : {}),
    ...(visit.offset ? { offset: visit.offset } : {}),
    ...(visit.rootsView ? { rootsView: true } : {}),
  };
}

export const validName = (name: string) =>
  !!name.trim() &&
  name !== "." &&
  name !== ".." &&
  !/[/\\]/.test(name) &&
  ![...name].some((c) => (c.codePointAt(0) ?? 0) < 32);

export function isRowDisabled(entry: Choice): boolean {
  return Boolean(
    entry.unavailable || entry.kind === "symlink-outside-root" || entry.restriction === "blocked",
  );
}

/** Why a row cannot be chosen, shown as its tooltip. */
export function disabledReason(entry: Choice): string | undefined {
  if (!isRowDisabled(entry)) return undefined;
  return (
    entry.unavailableReason ??
    entry.symlinkHint ??
    entry.restrictionReason ??
    "This location cannot be chosen."
  );
}

/** Whether this picker can choose the entry: folders, Git repository roots, or database files. */
export function canChooseEntry(picker: PickerKind, entry: Choice | undefined): boolean {
  if (!entry || isRowDisabled(entry)) return false;
  if (picker === "database-open") return !entry.directory;
  if (!entry.directory) return false;
  return picker !== "repository" || entry.isGitRepo === true;
}

/** A short fact shown with the selection when a repository picker cannot choose it. */
export function selectionNote(picker: PickerKind, entry: Choice | undefined): string | undefined {
  if (picker !== "repository" || !entry?.directory || isRowDisabled(entry) || entry.isGitRepo)
    return undefined;
  return "Not a Git repository";
}

export function toNodes(choices: Choices): PickerNode[] {
  return choices.entries
    .filter((entry) => entry.name !== "." && entry.name !== "..")
    .map((entry) => ({ entry }));
}

export function withChildren(node: PickerNode, choices: Choices): PickerNode {
  return {
    entry: node.entry,
    children: toNodes(choices),
    more: choices.nextOffset,
  };
}

/** Adds the next page of a long folder after the entries already shown. */
export function withNextPage(node: PickerNode, choices: Choices): PickerNode {
  return {
    entry: node.entry,
    children: [...(node.children ?? []), ...toNodes(choices)],
    more: choices.nextOffset,
  };
}

export function findNode(nodes: readonly PickerNode[], id: string): PickerNode | undefined {
  for (const node of nodes) {
    if (node.entry.id === id) return node;
    const found = node.children && findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
}

/**
 * The separator a host path uses. The browser cannot know the backend's operating system, but a
 * Windows path names its drive (`C:\`) or server (`\\server`), and joins with a backslash.
 */
const separatorOf = (path: string) =>
  /^[A-Za-z]:\\/.test(path) || path.startsWith("\\\\") ? "\\" : "/";

/** The full path of a node: roots are named by their absolute path, folders by their own name. */
export function pathOf(
  nodes: readonly PickerNode[],
  id: string,
  parent?: string,
): string | undefined {
  for (const node of nodes) {
    const separator = parent === undefined ? "" : separatorOf(parent);
    const here =
      parent === undefined
        ? node.entry.name
        : `${parent.endsWith(separator) ? parent : `${parent}${separator}`}${node.entry.name}`;
    if (node.entry.id === id) return here;
    const found = node.children && pathOf(node.children, id, here);
    if (found) return found;
  }
  return undefined;
}

export function updateNode(
  nodes: readonly PickerNode[],
  id: string,
  change: (node: PickerNode) => PickerNode,
): PickerNode[] {
  return nodes.map((node) =>
    node.entry.id === id
      ? change(node)
      : node.children
        ? { ...node, children: updateNode(node.children, id, change) }
        : node,
  );
}

/**
 * Opens the tree down to the location the server chose to start in. `crumbs` are the ancestors
 * of that location from its workspace root, and `listings` hold each one's own contents.
 */
export function revealLocation(
  tops: readonly PickerNode[],
  crumbs: readonly { label: string }[],
  listings: readonly Choices[],
): { nodes: PickerNode[]; expanded: string[]; target: string | undefined } {
  const first = crumbs[0];
  const rootIndex = first ? tops.findIndex((node) => node.entry.name === first.label) : -1;
  const top = tops[rootIndex];
  const rootListing = listings[0];
  if (!top || !rootListing) return { nodes: [...tops], expanded: [], target: undefined };
  const path: PickerNode[] = [withChildren(top, rootListing)];
  for (let index = 1; index < crumbs.length; index++) {
    const listing = listings[index];
    const label = crumbs[index]?.label;
    const child = path[index - 1]?.children?.find(
      (node) => node.entry.name === label && node.entry.directory,
    );
    if (!child || !listing) break;
    path.push(withChildren(child, listing));
  }
  for (let index = path.length - 1; index > 0; index--) {
    const child = path[index];
    const parent = path[index - 1];
    if (child && parent)
      path[index - 1] = {
        ...parent,
        children: (parent.children ?? []).map((node) =>
          node.entry.id === child.entry.id ? child : node,
        ),
      };
  }
  const nodes = tops.map((node, index) => (index === rootIndex ? (path[0] ?? node) : node));
  return {
    nodes,
    expanded: path.map((node) => node.entry.id),
    target: path[path.length - 1]?.entry.id,
  };
}

export interface PickerState {
  nodes: PickerNode[];
  expanded: ReadonlySet<string>;
  selected: string | undefined;
  loading: boolean;
  failure: string;
  working: boolean;
  /** The New folder name while its field is open. */
  folderName: string | null;
  folderTouched: boolean;
  filename: string;
  confirming: boolean;
  showAnswerError: boolean;
  /** A row to scroll to and focus, such as the start location or a new folder. */
  reveal: string | undefined;
}

/** Values the dialog derives from its state. */
export function pickerView(state: PickerState, picker: PickerKind, busy: boolean) {
  const chosen = state.selected ? findNode(state.nodes, state.selected) : undefined;
  const locked = state.loading || busy || state.working;
  return {
    chosen,
    chosenPath: state.selected ? pathOf(state.nodes, state.selected) : undefined,
    chosenFolder: chosen?.entry.directory === true && !isRowDisabled(chosen.entry),
    note: selectionNote(picker, chosen?.entry),
    locked,
    canChoose:
      !locked &&
      canChooseEntry(picker, chosen?.entry) &&
      (picker !== "database-create" || validName(state.filename)),
    needsConfirmation:
      (picker === "folder" || picker === "repository") && chosen?.entry.restriction === "warn",
  };
}

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message ? cause.message : fallback;

/** An external store for one open chooser (see `useSyncExternalStore`). */
export class PickerModel {
  private state: PickerState = {
    nodes: [],
    expanded: new Set(),
    selected: undefined,
    loading: true,
    failure: "",
    working: false,
    folderName: null,
    folderTouched: false,
    filename: "code60.sqlite",
    confirming: false,
    showAnswerError: false,
    reveal: undefined,
  };
  private readonly listeners = new Set<() => void>();
  private readonly opening = new Set<string>();
  /** Bumped on dispose so late results from an earlier mount are dropped. */
  private generation = 0;

  constructor(
    readonly picker: PickerKind,
    private readonly request: ChooserRequest,
  ) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly getState = () => this.state;

  private update(change: Partial<PickerState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Loads the roots and opens the tree down to the server's starting location. */
  async start(): Promise<void> {
    const generation = ++this.generation;
    this.update({ loading: true, failure: "" });
    try {
      const [roots, start] = await Promise.all([
        this.request({ rootsView: true }),
        this.request({}),
      ]);
      const crumbs = start.isRootsView
        ? []
        : (start.breadcrumbs ?? []).flatMap((crumb) =>
            crumb.id ? [{ id: crumb.id, label: crumb.label }] : [],
          );
      const listings = await Promise.all(
        crumbs.map((crumb) => this.request({ directory: crumb.id })),
      );
      if (generation !== this.generation) return;
      const reveal = revealLocation(toNodes(roots), crumbs, listings);
      this.update({
        nodes: reveal.nodes,
        expanded: new Set(reveal.expanded),
        loading: false,
        reveal: reveal.target,
        ...(this.picker === "database-create" ? { selected: reveal.target } : {}),
      });
    } catch (cause) {
      if (generation !== this.generation) return;
      this.update({ failure: message(cause, "Could not list folders."), loading: false });
    }
  }

  dispose() {
    this.generation++;
  }

  toggle(id: string, open: boolean | undefined) {
    const expanded = new Set(this.state.expanded);
    if (open) expanded.add(id);
    else expanded.delete(id);
    this.update({ expanded });
    if (open && findNode(this.state.nodes, id)?.children === undefined) void this.loadChildren(id);
  }

  /** Lists a folder the first time it opens, or its next page for Show more. */
  async loadChildren(id: string, offset?: number): Promise<void> {
    if (this.opening.has(id)) return;
    this.opening.add(id);
    const generation = this.generation;
    this.update({ failure: "" });
    try {
      const listing = await this.request({ directory: id, ...(offset ? { offset } : {}) });
      if (generation !== this.generation) return;
      this.update({
        nodes: updateNode(this.state.nodes, id, (node) =>
          offset ? withNextPage(node, listing) : withChildren(node, listing),
        ),
        ...(listing.diagnostic ? { failure: listing.diagnostic.message } : {}),
      });
    } catch (cause) {
      if (generation !== this.generation) return;
      const expanded = new Set(this.state.expanded);
      expanded.delete(id);
      this.update({ failure: message(cause, "Could not list this folder."), expanded });
    } finally {
      this.opening.delete(id);
    }
  }

  select(id: string, busy: boolean) {
    if (!pickerView(this.state, this.picker, busy).locked && findNode(this.state.nodes, id))
      this.update({ selected: id });
  }

  openNameEditor() {
    this.update({ folderName: "", folderTouched: false });
  }

  closeNameEditor() {
    this.update({ folderName: null, folderTouched: false });
  }

  setFolderName(folderName: string) {
    this.update({ folderName, folderTouched: true });
  }

  setFilename(filename: string) {
    this.update({ filename });
  }

  /** Makes a folder inside the selected one, then selects and reveals it. */
  async createFolder(busy: boolean): Promise<void> {
    const view = pickerView(this.state, this.picker, busy);
    const name = this.state.folderName;
    if (!view.chosen || !view.chosenFolder || name === null || !validName(name) || view.locked)
      return;
    const parent = view.chosen.entry.id;
    const trimmed = name.trim();
    const generation = this.generation;
    this.update({ working: true, failure: "" });
    try {
      await this.request({ directory: parent, createDirectory: trimmed });
      const refreshed = await this.request({ directory: parent });
      if (generation !== this.generation) return;
      const created = toNodes(refreshed).find((node) => node.entry.name === trimmed);
      this.update({
        nodes: updateNode(this.state.nodes, parent, (node) => withChildren(node, refreshed)),
        expanded: new Set(this.state.expanded).add(parent),
        folderName: null,
        folderTouched: false,
        ...(created ? { selected: created.entry.id, reveal: created.entry.id } : {}),
      });
    } catch (cause) {
      if (generation === this.generation)
        this.update({ failure: message(cause, "Could not create the folder.") });
    } finally {
      if (generation === this.generation) this.update({ working: false });
    }
  }

  /** The primary action: restricted folders ask first, everything else is answered directly. */
  choose(answer: PickerAnswer, busy: boolean) {
    if (pickerView(this.state, this.picker, busy).needsConfirmation)
      this.update({ confirming: true });
    else void this.submit(answer, busy);
  }

  cancelConfirmation() {
    this.update({ confirming: false });
  }

  confirm(answer: PickerAnswer, busy: boolean) {
    this.update({ confirming: false });
    void this.submit(answer, busy, { acknowledgeWarning: true });
  }

  async submit(answer: PickerAnswer, busy: boolean, options?: HostPickerAnswerOptions) {
    const view = pickerView(this.state, this.picker, busy);
    if (!view.canChoose || !view.chosen) return;
    const generation = this.generation;
    this.update({ working: true, showAnswerError: true });
    try {
      await answer(
        true,
        view.chosen.entry.id,
        this.picker === "database-create" ? this.state.filename : undefined,
        options,
      );
    } finally {
      if (generation === this.generation) this.update({ working: false });
    }
  }
}
