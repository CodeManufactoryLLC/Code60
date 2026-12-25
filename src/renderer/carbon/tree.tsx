import type { CarbonIconType } from "@carbon/icons-react";
import { FeatureFlags, TreeNode, TreeView } from "@carbon/react";
import { type ReactNode, useEffect, useId, useMemo } from "react";

/**
 * One row of a shared tree. A branch with `children` undefined has not been listed yet, so it
 * shows a Loading row while expanded.
 */
export interface TreeItem {
  id: string;
  label: string;
  branch: boolean;
  icon?: CarbonIconType | undefined;
  disabled?: boolean | undefined;
  /** Hover text: a disabled reason or a full path. */
  title?: string | undefined;
  /** A muted suffix after the label, such as "Symbolic link". */
  detail?: string | undefined;
  children?: readonly TreeItem[] | undefined;
  more?: { label: string; onMore(): void } | undefined;
}

export interface TreeSelection {
  ids: readonly string[];
  onChange(ids: string[]): void;
}

export interface TreePoint {
  x: number;
  y: number;
}

export interface CarbonTreeProps {
  label: string;
  items: readonly TreeItem[];
  size: "xs" | "sm";
  /** Where branch chevrons sit: before the name, or at the row's end like the chat list's groups. */
  chevrons?: "start" | "end";
  className?: string;
  expanded: ReadonlySet<string>;
  onExpandedChange(next: Set<string>): void;
  selected?: string | null | undefined;
  onSelect(id: string): void;
  /** A double-click or Enter on an enabled leaf. */
  onActivate?: ((id: string) => void) | undefined;
  /** A double-click on an enabled leaf, when it does something other than Enter. */
  onOpen?: ((id: string) => void) | undefined;
  /**
   * Several rows chosen at once: a Ctrl or Command click adds or removes a row, and a plain click
   * chooses that row alone (and calls `onSelect`). Without it one row is selected at a time.
   */
  selection?: TreeSelection | undefined;
  /** A right-click, or the menu key, on an enabled row; `point` is where its menu opens. */
  onContextMenu?: ((id: string, point: TreePoint) => void) | undefined;
  /** Row for an expanded branch with no children; without it such a branch shows as a leaf. */
  emptyLabel?: string;
  /** Scroll to and focus this row once it has rendered. */
  reveal?: string | undefined;
}

const TOGGLE = ".cds--tree-parent-node__toggle";
const ROW = '[role="treeitem"]';
/** Keys typed within this many milliseconds of each other build one type-ahead query. */
const TYPE_AHEAD_MS = 500;

/** Scrolls a tree row into view and focuses it once it has rendered. */
export function revealTreeNode(id: string | undefined) {
  if (!id) return;
  requestAnimationFrame(() => {
    const target = document.getElementById(id);
    target?.scrollIntoView({ block: "nearest" });
    target?.focus({ preventScroll: true });
  });
}

/** Document ids are namespaced per tree, so a folder named `root` never collides with the page. */
export const rowId = (tree: string, id: string) => `${tree}-i-${id}`;
const syntheticId = (tree: string, kind: "loading" | "more" | "empty" | "closed", id: string) =>
  `${tree}-s-${kind}-${id}`;

/** Rows a user can see, in order: children appear only beneath expanded, listed branches. */
export function visibleRows(items: readonly TreeItem[], expanded: ReadonlySet<string>): TreeItem[] {
  return items.flatMap((item) => [
    item,
    ...(item.branch && expanded.has(item.id) && item.children
      ? visibleRows(item.children, expanded)
      : []),
  ]);
}

/** The ids of every listed branch beneath an item. */
function branchDescendants(item: TreeItem): string[] {
  return (item.children ?? []).flatMap((child) =>
    child.branch && !child.disabled ? [child.id, ...branchDescendants(child)] : [],
  );
}

/** The list an item sits in (the top level or its parent's children). */
export function siblingsOf(
  items: readonly TreeItem[],
  id: string,
): readonly TreeItem[] | undefined {
  if (items.some((item) => item.id === id)) return items;
  for (const item of items) {
    const found = item.children && siblingsOf(item.children, id);
    if (found) return found;
  }
  return undefined;
}

function toggled(expanded: ReadonlySet<string>, id: string, open: boolean): Set<string> {
  const next = new Set(expanded);
  if (open) next.add(id);
  else next.delete(id);
  return next;
}

/** Alt-click: open or close a branch together with every listed branch beneath it. */
function recursive(expanded: ReadonlySet<string>, item: TreeItem, open: boolean) {
  let next = new Set(expanded);
  for (const id of [item.id, ...branchDescendants(item)]) next = toggled(next, id, open);
  return next;
}

/** `*`: open every enabled branch beside the focused row. */
function withSiblings(expanded: ReadonlySet<string>, siblings: readonly TreeItem[]) {
  const next = new Set(expanded);
  for (const item of siblings) if (item.branch && !item.disabled) next.add(item.id);
  return next;
}

export type ClickIntent = "swallow" | "recursive" | "pass";

/**
 * A chevron's second click in a double-click would undo the first, so it is swallowed; the same
 * holds for Show more. Alt-click on a chevron opens or closes the whole listed subtree.
 */
export function clickIntent(click: {
  chevron: boolean;
  more: boolean;
  detail: number;
  altKey: boolean;
}): ClickIntent {
  if ((click.chevron || click.more) && click.detail >= 2) return "swallow";
  if (click.chevron && click.altKey) return "recursive";
  return "pass";
}

export interface TypeAheadBuffer {
  text: string;
  at: number;
}

export function typeAhead(buffer: TypeAheadBuffer, key: string, now: number): TypeAheadBuffer {
  return { text: now - buffer.at <= TYPE_AHEAD_MS ? buffer.text + key : key, at: now };
}

/**
 * The next enabled visible row whose label starts with the query. A single character moves past
 * the current row, so repeating it cycles; a longer query may stay on the current row.
 */
export function nextMatch(rows: readonly TreeItem[], from: string | undefined, query: string) {
  const text = query.toLocaleLowerCase();
  const start = rows.findIndex((row) => row.id === from);
  const offset = text.length === 1 ? 1 : 0;
  for (let step = 0; step < rows.length; step++) {
    const row = rows[(Math.max(start, 0) + offset + step) % rows.length];
    if (row && !row.disabled && row.label.toLocaleLowerCase().startsWith(text)) return row;
  }
  return undefined;
}

interface TreeKey {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export const isTypeAheadKey = (event: TreeKey) =>
  event.key.length === 1 &&
  event.key !== " " &&
  event.key !== "*" &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey;

/** Moves keyboard focus, and the single tab stop, to a row. */
export function focusRow(id: string) {
  const row = document.getElementById(id);
  if (!row) return;
  for (const other of row
    .closest('[role="tree"]')
    ?.querySelectorAll<HTMLElement>('[tabindex="0"]') ?? [])
    other.tabIndex = -1;
  row.tabIndex = 0;
  row.focus();
  row.scrollIntoView({ block: "nearest" });
}

interface Closest {
  id?: string;
  closest(selector: string): Closest | null;
  getBoundingClientRect?(): { left: number; bottom: number };
}

/** The parts of a DOM event the controller reads, so tests can drive it without a DOM. */
export interface TreeEvent extends Partial<TreeKey> {
  target: unknown;
  detail?: number;
  repeat?: boolean;
  clientX?: number;
  clientY?: number;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface TreeRow {
  item: TreeItem;
  more?: boolean;
}

export interface TreeState {
  tree: string;
  items: readonly TreeItem[];
  expanded: ReadonlySet<string>;
  rows: ReadonlyMap<string, TreeRow>;
  onExpandedChange(next: Set<string>): void;
  onActivate?: ((id: string) => void) | undefined;
  onOpen?: ((id: string) => void) | undefined;
  onContextMenu?: ((id: string, point: TreePoint) => void) | undefined;
}

/**
 * IDE behaviors Carbon's tree does not have, handled once on the tree element: double-click,
 * chevron double-click, Alt-click, Enter on a leaf, type-ahead and `*`.
 */
export class TreeController {
  state: TreeState = {
    tree: "",
    items: [],
    expanded: new Set(),
    rows: new Map(),
    onExpandedChange: () => {},
  };
  private buffer: TypeAheadBuffer = { text: "", at: Number.NEGATIVE_INFINITY };
  /** Whether the click being handled held Ctrl or Command, which adds to a selection. */
  adding = false;

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly focus: (id: string) => void = focusRow,
  ) {}

  private find(event: TreeEvent) {
    const target = event.target as Closest | null;
    if (typeof target?.closest !== "function") return undefined;
    const element = target.closest(ROW);
    const row = element?.id ? this.state.rows.get(element.id) : undefined;
    return row && { ...row, chevron: target.closest(TOGGLE) !== null };
  }

  clickCapture = (event: TreeEvent) => {
    this.adding = event.ctrlKey === true || event.metaKey === true;
    const row = this.find(event);
    if (!row) return;
    const intent = clickIntent({
      chevron: row.chevron,
      more: row.more === true,
      detail: event.detail ?? 1,
      altKey: event.altKey === true,
    });
    if (intent === "pass") return;
    event.preventDefault();
    event.stopPropagation();
    if (intent === "recursive") {
      const { expanded, onExpandedChange } = this.state;
      onExpandedChange(recursive(expanded, row.item, !expanded.has(row.item.id)));
    }
  };

  doubleClick = (event: TreeEvent) => {
    const row = this.find(event);
    if (!row || row.more || row.chevron || row.item.disabled) return;
    const { expanded, onExpandedChange, onActivate } = this.state;
    if (row.item.branch)
      onExpandedChange(toggled(expanded, row.item.id, !expanded.has(row.item.id)));
    else (this.state.onOpen ?? onActivate)?.(row.item.id);
  };

  /** Opens the row's menu at the pointer, or below the row when the keyboard asked for it. */
  contextMenu = (event: TreeEvent) => {
    const row = this.find(event);
    const show = this.state.onContextMenu;
    if (!row || row.more || row.item.disabled || !show) return;
    event.preventDefault();
    let point = { x: event.clientX ?? 0, y: event.clientY ?? 0 };
    if (point.x === 0 && point.y === 0) {
      const box = (event.target as Closest).closest(ROW)?.getBoundingClientRect?.();
      if (box) point = { x: box.left, y: box.bottom };
    }
    show(row.item.id, point);
  };

  /** The rows a tree selection names, from the document ids Carbon reports. */
  chosen(ids: ReadonlyArray<string | number> | undefined): string[] {
    return (ids ?? []).flatMap((id) => {
      const row = this.state.rows.get(String(id));
      return row && !row.more ? [row.item.id] : [];
    });
  }

  keyDownCapture = (event: TreeEvent) => {
    this.adding = false;
    const row = this.find(event);
    if (!row || row.more || row.item.disabled) return;
    const { item } = row;
    const { items, expanded, onExpandedChange, onActivate, tree } = this.state;
    const key = {
      key: event.key ?? "",
      altKey: event.altKey === true,
      ctrlKey: event.ctrlKey === true,
      metaKey: event.metaKey === true,
    };
    if (key.key === "Enter") {
      if (item.branch) return;
      // Activation may replace the tree before Carbon's own handler runs, so the key must not
      // go on to click whatever control receives focus next.
      event.preventDefault();
      if (!event.repeat) onActivate?.(item.id);
    } else if (key.key === "*") {
      event.preventDefault();
      onExpandedChange(withSiblings(expanded, siblingsOf(items, item.id) ?? []));
    } else if (isTypeAheadKey(key)) {
      this.buffer = typeAhead(this.buffer, key.key, this.now());
      const match = nextMatch(visibleRows(items, expanded), item.id, this.buffer.text);
      if (!match) return;
      event.preventDefault();
      if (match.id !== item.id) this.focus(rowId(tree, match.id));
    }
  };
}

function rowLabel(item: TreeItem): ReactNode {
  const detail = item.detail && <span className="code60-tree__detail">{item.detail}</span>;
  return detail ? (
    <>
      {item.label}
      {detail}
    </>
  ) : (
    item.label
  );
}

/**
 * The shared Carbon tree for file and folder browsing. Single click selects, the chevron or a
 * double-click toggles, and a leaf's double-click or Enter activates it. Collapsed branches render
 * one hidden placeholder instead of their children, so large folders cost nothing until opened.
 */
export function CarbonTree({
  label,
  items,
  size,
  chevrons = "start",
  className,
  expanded,
  onExpandedChange,
  selected,
  onSelect,
  onActivate,
  onOpen,
  selection,
  onContextMenu,
  emptyLabel,
  reveal,
}: CarbonTreeProps) {
  const tree = useId();
  const controller = useMemo(() => new TreeController(), []);
  const rows = new Map<string, TreeRow>();
  // Carbon indents a row by whether it has an icon and a leading chevron. Without that chevron the
  // icon goes in the label, so rows with and without one start at the same edge.
  const inlineIcon = chevrons === "end";
  const placeholder = (kind: "loading" | "empty" | "closed", item: TreeItem, text: string) => (
    <TreeNode key={`:${kind}`} id={syntheticId(tree, kind, item.id)} label={text} disabled />
  );
  const branchChildren = (item: TreeItem): ReactNode[] | undefined => {
    if (!item.branch || item.disabled) return undefined;
    const known = item.children;
    const empty = known !== undefined && known.length === 0 && !item.more;
    if (empty && !emptyLabel) return undefined;
    if (!expanded.has(item.id)) return [placeholder("closed", item, "")];
    if (!known) return [placeholder("loading", item, "Loading…")];
    if (empty) return [placeholder("empty", item, emptyLabel ?? "")];
    const nodes = known.map(render);
    if (item.more) {
      const { more } = item;
      const id = syntheticId(tree, "more", item.id);
      rows.set(id, { item, more: true });
      nodes.push(
        <TreeNode key=":more" id={id} label={more.label} onSelect={() => more.onMore()} />,
      );
    }
    return nodes;
  };
  function render(item: TreeItem): ReactNode {
    const id = rowId(tree, item.id);
    rows.set(id, { item });
    const children = branchChildren(item);
    const Icon = item.icon;
    return (
      <TreeNode
        key={item.id}
        id={id}
        label={
          inlineIcon && Icon ? (
            <>
              <Icon className="cds--tree-node__icon code60-tree__icon" />
              {rowLabel(item)}
            </>
          ) : (
            rowLabel(item)
          )
        }
        aria-label={[item.label, item.detail].filter(Boolean).join(", ")}
        disabled={item.disabled === true}
        {...(item.title ? { title: item.title } : {})}
        {...(Icon && !inlineIcon ? { renderIcon: Icon } : {})}
        isExpanded={children !== undefined && expanded.has(item.id)}
        onToggle={(open?: boolean) => onExpandedChange(toggled(expanded, item.id, open === true))}
      >
        {children}
      </TreeNode>
    );
  }
  const nodes = items.map(render);
  controller.state = {
    tree,
    items,
    expanded,
    rows,
    onExpandedChange,
    onActivate,
    onOpen,
    onContextMenu,
  };
  useEffect(() => revealTreeNode(reveal && rowId(tree, reveal)), [reveal, tree]);
  const chosen = selected ? rowId(tree, selected) : undefined;
  const shownSelection = selection?.ids.length
    ? selection.ids.map((id) => rowId(tree, id))
    : chosen
      ? [chosen]
      : [];
  return (
    <FeatureFlags flags={{ "enable-treeview-controllable": true }}>
      <TreeView
        label={label}
        hideLabel
        size={size}
        className={["code60-tree", chevrons === "end" && "code60-tree--chevrons-end", className]
          .filter(Boolean)
          .join(" ")}
        multiselect={selection !== undefined}
        selected={shownSelection}
        active={chosen ?? ""}
        onActivate={() => {}}
        onSelect={(ids: Array<string | number> | undefined) => {
          const picked = controller.chosen(ids);
          if (selection && controller.adding) return selection.onChange(picked);
          const id = selection ? picked.at(-1) : picked[0];
          if (id === undefined) return;
          selection?.onChange([id]);
          onSelect(id);
        }}
        onClickCapture={controller.clickCapture}
        onDoubleClick={controller.doubleClick}
        onContextMenu={controller.contextMenu}
        onKeyDownCapture={controller.keyDownCapture}
      >
        {nodes}
      </TreeView>
    </FeatureFlags>
  );
}
