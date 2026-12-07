import type { MenuActionItem } from "./menu-items.js";
import {
  activatePanel,
  closeGroup,
  closePanel,
  type DockEdge,
  dockPanel,
  findGroup,
  groupLabel,
  listGroups,
  movePanel,
  PANEL_KIND_INFO,
  PANEL_KINDS,
  type PanelKind,
  panelsOfKind,
  panelTitle,
  reorderPanel,
  splitGroup,
  toggleMaximize,
  type WorkbenchLayout,
} from "./mission-control-layout.js";

/**
 * Menu and keyboard actions for the workbench, kept pure: each action hands the next layout to
 * `apply`, so tests can run every menu item without a DOM.
 */

export type ApplyLayout = (next: WorkbenchLayout) => void;

/** Group menu: the keyboard path for everything drag and drop does, plus split and close. */
export function groupMenuActions(
  layout: WorkbenchLayout,
  groupId: string,
  apply: ApplyLayout,
): MenuActionItem[][] {
  const group = findGroup(layout, groupId);
  if (!group) return [];
  const active = group.active;
  const title = panelTitle(layout, active);
  const canSplitAlone =
    group.panels.length > 1 ||
    !PANEL_KIND_INFO[layout.panels[active]?.kind ?? "terminal"].singleton;
  const moveTo = listGroups(layout.root)
    .filter((other) => other.id !== groupId)
    .map((other) => ({
      id: `move-${other.id}`,
      label: `Move ${title} to ${groupLabel(layout, other.id)}`,
      run: () => apply(movePanel(layout, active, other.id)),
    }));
  const dock = (edge: Exclude<DockEdge, "center">, label: string): MenuActionItem => ({
    id: `dock-${edge}`,
    label,
    disabled: group.panels.length < 2,
    reason: group.panels.length < 2 ? "Only tab in this group" : undefined,
    run: () => apply(dockPanel(layout, active, groupId, edge)),
  });
  const maximized = layout.maximizedGroup === groupId;
  return [
    [
      {
        id: "split-right",
        label: "Split right",
        disabled: !canSplitAlone,
        run: () => apply(splitGroup(layout, groupId, "right")),
      },
      {
        id: "split-down",
        label: "Split down",
        disabled: !canSplitAlone,
        run: () => apply(splitGroup(layout, groupId, "bottom")),
      },
      {
        id: "maximize",
        label: maximized ? "Restore group" : "Maximize group",
        run: () => apply(toggleMaximize(layout, groupId)),
      },
    ],
    [
      dock("right", `Move ${title} to new group right`),
      dock("bottom", `Move ${title} to new group below`),
      ...moveTo,
    ],
    [
      {
        id: "close-panel",
        label: `Close ${title}`,
        danger: true,
        run: () => apply(closePanel(layout, active)),
      },
      {
        id: "close-group",
        label: "Close group",
        danger: true,
        disabled: group.panels.length < 2,
        run: () => apply(closeGroup(layout, groupId)),
      },
    ],
  ];
}

/** Add panel menu: every kind, with open singletons offered as Show instead of Add. */
export function addPanelActions(
  layout: WorkbenchLayout,
  add: (kind: PanelKind) => void,
): MenuActionItem[] {
  return PANEL_KINDS.map((kind) => {
    const info = PANEL_KIND_INFO[kind];
    const open = info.singleton && panelsOfKind(layout, kind).length > 0;
    return {
      id: `add-${kind}`,
      label: open ? `Show ${info.title}` : info.title,
      reason: info.description,
      run: () => add(kind),
    };
  });
}

export type TabKeyAction =
  | { type: "focus"; index: number }
  | { type: "reorder"; delta: -1 | 1 }
  | { type: "close" }
  | { type: "restore" };

/** Roving tablist keys, Alt+Left/Right to reorder, Delete to close, Escape to restore. */
export function tabKeyAction(
  key: string,
  altKey: boolean,
  index: number,
  count: number,
  maximized: boolean,
): TabKeyAction | null {
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const delta = key === "ArrowLeft" ? -1 : 1;
    if (altKey) return { type: "reorder", delta };
    return { type: "focus", index: (index + delta + count) % count };
  }
  if (key === "Home") return { type: "focus", index: 0 };
  if (key === "End") return { type: "focus", index: count - 1 };
  if (key === "Delete") return { type: "close" };
  if (key === "Escape" && maximized) return { type: "restore" };
  return null;
}

/**
 * The layout after a tab key action on `panelId` (tab `index` of `groupId`), and the tab that
 * should take focus once it renders: the newly focused tab, the moved tab, or the closed tab's
 * neighbour.
 */
export function applyTabKey(
  layout: WorkbenchLayout,
  groupId: string,
  panelId: string,
  index: number,
  action: TabKeyAction,
): { layout: WorkbenchLayout; focus: string | undefined } {
  const panels = findGroup(layout, groupId)?.panels ?? [];
  switch (action.type) {
    case "focus": {
      const next = panels[action.index];
      return { layout: next ? activatePanel(layout, next) : layout, focus: next };
    }
    case "reorder":
      return { layout: reorderPanel(layout, panelId, action.delta), focus: panelId };
    case "close":
      return {
        layout: closePanel(layout, panelId),
        focus: panels[index + 1] ?? panels[index - 1],
      };
    default:
      return { layout: toggleMaximize(layout, groupId), focus: undefined };
  }
}

/** The insertion index for a tab dropped over tab `overIndex`, before or after its midpoint. */
export function tabDropIndex(overIndex: number, pointerX: number, left: number, width: number) {
  return pointerX > left + width / 2 ? overIndex + 1 : overIndex;
}
