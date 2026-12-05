import { createContext, useContext, useEffect, useRef } from "react";

/** One action on a focusable item, such as Rename on a conversation row. */
export interface ItemAction {
  /** A registry command id, so the action's keys show wherever it does. */
  command: string;
  label: string;
  disabled?: boolean | undefined;
  reason?: string | undefined;
  danger?: boolean | undefined;
  run(): void;
}

/** One entry of a source's visible order, for previous and next. */
interface OrderedItem {
  id: string;
  selected: boolean;
  open(): void;
}

/**
 * A component that owns items of one kind: it names an item and its actions, and may list its
 * items in visible order. The item's element carries `data-command-item` (the kind) and
 * `data-command-item-id`, which is how focus finds the item.
 */
export interface ItemSource {
  kind: string;
  describe(id: string): { title: string; actions: ItemAction[] } | undefined;
  order?(): OrderedItem[];
}

/** The item sources currently mounted. */
export class ItemCommandRegistry {
  private readonly sources = new Set<ItemSource>();

  register(source: ItemSource): () => void {
    this.sources.add(source);
    return () => {
      this.sources.delete(source);
    };
  }

  describe(kind: string, id: string): { title: string; actions: ItemAction[] } | undefined {
    for (const source of this.sources) {
      if (source.kind !== kind) continue;
      const found = source.describe(id);
      if (found) return found;
    }
    return undefined;
  }

  /** Runs one action of an item; false when the item has no such enabled action. */
  run(kind: string, id: string, command: string): boolean {
    const action = this.describe(kind, id)?.actions.find((entry) => entry.command === command);
    if (!action || action.disabled) return false;
    action.run();
    return true;
  }

  /**
   * Opens the item before or after the selected one, in the order of the first source that has
   * a selection; with none selected, the first or last item. False when there is nowhere to go.
   */
  step(kind: string, direction: 1 | -1): boolean {
    let fallback: OrderedItem[] | undefined;
    for (const source of this.sources) {
      if (source.kind !== kind || !source.order) continue;
      const items = source.order();
      if (!items.length) continue;
      fallback ??= items;
      const at = items.findIndex((item) => item.selected);
      if (at < 0) continue;
      const next = items[at + direction];
      if (!next) return false;
      next.open();
      return true;
    }
    const first = direction === 1 ? fallback?.[0] : fallback?.at(-1);
    if (!first) return false;
    first.open();
    return true;
  }
}

export const ItemCommandsContext = createContext(new ItemCommandRegistry());

/**
 * Registers an item source while the component is mounted. The source is read through a ref, so
 * its callbacks always see the latest render without registering again.
 */
export function useItemSource(source: ItemSource): void {
  const registry = useContext(ItemCommandsContext);
  const latest = useRef(source);
  latest.current = source;
  const kind = source.kind;
  const ordered = source.order !== undefined;
  useEffect(
    () =>
      registry.register({
        kind,
        describe: (id) => latest.current.describe(id),
        ...(ordered ? { order: () => latest.current.order?.() ?? [] } : {}),
      }),
    [registry, kind, ordered],
  );
}

/** The attributes that mark an element as an item for keyboard commands. */
export const itemAttributes = (kind: string, id: string) => ({
  "data-command-item": kind,
  "data-command-item-id": id,
});

/** Something that can be asked for its closest item, across shadow roots. */
export interface ItemElement {
  closest(selector: string): ItemElement | null;
  getAttribute(name: string): string | null;
  getRootNode?(): unknown;
}

/** The item that contains `element`, looking through web component shadow roots. */
export function focusedItem(
  element: ItemElement | null | undefined,
): { kind: string; id: string } | undefined {
  let current: ItemElement | null | undefined = element;
  while (current) {
    const found = current.closest("[data-command-item]");
    if (found) {
      const kind = found.getAttribute("data-command-item");
      const id = found.getAttribute("data-command-item-id");
      return kind && id ? { kind, id } : undefined;
    }
    const root = current.getRootNode?.() as { host?: ItemElement } | undefined;
    current = root?.host;
  }
  return undefined;
}
