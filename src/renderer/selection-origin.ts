import { useRef } from "react";

/**
 * The selection is immediate. Only its painted indicator travels from the previous
 * item. Read both positions in the same layout, after any tab resize or scroll.
 * Kept local to a strip so opening another workspace never borrows its selection.
 */
export function useSelectionOrigin(axis: "horizontal" | "vertical") {
  const previous = useRef<HTMLElement | null>(null);
  return (item: HTMLElement | null) => {
    if (!item || item === previous.current) return;
    const last = previous.current;
    previous.current = item;
    if (!last) return;
    // A closed tab has no position. A new selection then settles in place.
    if (!last.isConnected) {
      item.style.removeProperty("--selection-origin");
      item.style.setProperty("--selection-duration", "var(--quick-exit)");
      return;
    }
    item.style.removeProperty("--selection-duration");
    const from = last.getBoundingClientRect();
    const to = item.getBoundingClientRect();
    const offset = axis === "horizontal" ? from.left - to.left : from.top - to.top;
    item.style.setProperty("--selection-origin", `${offset}px`);
  };
}
