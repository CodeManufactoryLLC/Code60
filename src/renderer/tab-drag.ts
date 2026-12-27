import { type DragEvent, useRef, useState } from "react";

export type TabDragGroup = "tab" | "document" | "sidecar";

export const TAB_DRAG_MIMES: Record<TabDragGroup, string> = {
  tab: "application/x-code60-main-tab",
  document: "application/x-code60-document-tab",
  sidecar: "application/x-code60-sidecar-tab",
};

export interface TabBox {
  left: number;
  width: number;
}

export interface TabDropIndicator {
  /** Destination index passed to `move(key, to)` (`0..count - 1`). */
  to: number;
  /** Index of the tab element that draws the insertion line, and which edge draws it. */
  atIndex: number;
  edge: "before" | "after";
}

/**
 * Resolves the reordered destination index and visual drop edge when dragging the tab at
 * `fromIndex` to `pointerX` across `boxes`. Returns `undefined` when dropping at `pointerX`
 * would leave the tab in its current position.
 */
export function resolveTabDrop(
  boxes: readonly TabBox[],
  fromIndex: number,
  pointerX: number,
): TabDropIndicator | undefined {
  const count = boxes.length;
  if (fromIndex < 0 || fromIndex >= count || count < 2) return undefined;

  let slot: number;
  const first = boxes[0] as TabBox;
  const last = boxes[count - 1] as TabBox;
  if (pointerX < first.left) {
    slot = 0;
  } else if (pointerX >= last.left + last.width) {
    slot = count;
  } else {
    let overIndex = count - 1;
    for (let index = 0; index < count; index += 1) {
      const box = boxes[index] as TabBox;
      if (pointerX < box.left + box.width) {
        overIndex = index;
        break;
      }
    }
    if (overIndex === fromIndex) return undefined;
    const overBox = boxes[overIndex] as TabBox;
    const midpoint = overBox.left + overBox.width / 2;
    if (overIndex === fromIndex + 1) {
      slot = overIndex + 1;
    } else if (overIndex === fromIndex - 1) {
      slot = overIndex;
    } else if (overIndex > fromIndex) {
      slot = pointerX >= midpoint ? overIndex + 1 : overIndex;
    } else {
      slot = pointerX <= midpoint ? overIndex : overIndex + 1;
    }
  }

  const clamped = Math.max(0, Math.min(count, slot));
  const to = fromIndex < clamped ? clamped - 1 : clamped;
  if (to === fromIndex) return undefined;
  return clamped < count
    ? { to, atIndex: clamped, edge: "before" }
    : { to, atIndex: count - 1, edge: "after" };
}

export interface TabGroupAdapter {
  keys: readonly string[];
  move(key: string, to: number, count: number): void;
}

interface ActiveTabDrag {
  group: TabDragGroup;
  key: string;
}

interface TabDragView {
  group: TabDragGroup;
  draggingKey: string;
  drop?: TabDropIndicator | undefined;
}

function measureGroupBoxes(container: HTMLElement, group: TabDragGroup): TabBox[] {
  const nodes = container.querySelectorAll<HTMLElement>(`[data-tab-group="${group}"]`);
  return Array.from(nodes, (node) => node.getBoundingClientRect());
}

/**
 * Shared HTML5 drag-and-drop reordering for horizontal tab strips. Each tab group (`"tab"`,
 * `"document"`, `"sidecar"`) reorders strictly within its own group and exposes live insertion
 * indicators (`data-drop="before" | "after"`) and active drag dimming (`data-dragging="true"`).
 */
export function useTabStripDrag(groups: Partial<Record<TabDragGroup, TabGroupAdapter>>) {
  const activeRef = useRef<ActiveTabDrag | undefined>(undefined);
  const [dragView, setDragView] = useState<TabDragView | undefined>(undefined);

  const resolveMatch = (event: DragEvent<HTMLElement>) => {
    const active = activeRef.current;
    if (active) {
      const adapter = groups[active.group];
      const fromIndex = adapter ? adapter.keys.indexOf(active.key) : -1;
      if (adapter && fromIndex !== -1) {
        return { group: active.group, key: active.key, adapter, fromIndex };
      }
    }
    const types = Array.from(event.dataTransfer?.types ?? []);
    for (const [group, mime] of Object.entries(TAB_DRAG_MIMES) as [TabDragGroup, string][]) {
      const adapter = groups[group];
      if (!adapter || !types.includes(mime)) continue;
      const key = event.dataTransfer.getData(mime);
      const fromIndex = key ? adapter.keys.indexOf(key) : -1;
      if (fromIndex !== -1) return { group, key, adapter, fromIndex };
    }
    return undefined;
  };

  return {
    stripProps: {
      onDragOver(event: DragEvent<HTMLElement>) {
        const match = resolveMatch(event);
        if (!match || match.adapter.keys.length < 2) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const boxes = measureGroupBoxes(event.currentTarget, match.group);
        const drop = resolveTabDrop(boxes, match.fromIndex, event.clientX);
        setDragView((prev) =>
          prev?.group === match.group &&
          prev.draggingKey === match.key &&
          prev.drop?.to === drop?.to &&
          prev.drop?.atIndex === drop?.atIndex &&
          prev.drop?.edge === drop?.edge
            ? prev
            : { group: match.group, draggingKey: match.key, drop },
        );
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        const related = event.relatedTarget as Node | null;
        if (related && event.currentTarget.contains?.(related)) return;
        setDragView((prev) =>
          prev?.drop ? { group: prev.group, draggingKey: prev.draggingKey } : prev,
        );
      },
      onDrop(event: DragEvent<HTMLElement>) {
        const match = resolveMatch(event);
        if (!match) return;
        event.preventDefault();
        const boxes = measureGroupBoxes(event.currentTarget, match.group);
        const drop = resolveTabDrop(boxes, match.fromIndex, event.clientX);
        activeRef.current = undefined;
        setDragView(undefined);
        if (drop) match.adapter.move(match.key, drop.to, match.adapter.keys.length);
      },
    },
    itemProps(group: TabDragGroup, key: string, index: number) {
      const isGroup = dragView?.group === group;
      return {
        draggable: true as const,
        "data-tab-group": group,
        "data-dragging": isGroup && dragView.draggingKey === key ? true : undefined,
        "data-drop": isGroup && dragView.drop?.atIndex === index ? dragView.drop.edge : undefined,
        onDragStart(event: DragEvent<HTMLElement>) {
          const target = event.target as { closest?: (selector: string) => Element | null } | null;
          if (target?.closest?.(".chat-tab-close")) {
            event.preventDefault();
            return;
          }
          activeRef.current = { group, key };
          event.dataTransfer.setData(TAB_DRAG_MIMES[group], key);
          event.dataTransfer.effectAllowed = "move";
          // Chrome cancels a drag whose dragstart mutates the DOM, so mark it next frame.
          const mark = () => {
            if (activeRef.current?.group === group && activeRef.current.key === key) {
              setDragView({ group, draggingKey: key });
            }
          };
          if (typeof requestAnimationFrame === "function") requestAnimationFrame(mark);
          else mark();
        },
        onDragEnd() {
          activeRef.current = undefined;
          setDragView(undefined);
        },
      };
    },
  };
}
