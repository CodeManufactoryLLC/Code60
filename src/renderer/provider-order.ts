/** Pure rules for reordering the Providers list; position 1 is the primary. */

/** The drag data type that marks a provider row being dragged. */
export const PROVIDER_DRAG_TYPE = "application/x-code60-provider";

/** Alt+ArrowUp and Alt+ArrowDown move the focused row; returns the target index, if any. */
export function orderKeyTarget(
  key: string,
  altKey: boolean,
  index: number,
  count: number,
): number | undefined {
  if (!altKey || (key !== "ArrowUp" && key !== "ArrowDown")) return undefined;
  const to = index + (key === "ArrowUp" ? -1 : 1);
  return to < 0 || to >= count ? undefined : to;
}

/** What a screen reader hears after a move. */
export function moveAnnouncement(name: string, to: number, count: number): string {
  return `${name} moved to position ${to + 1} of ${count}.${to === 0 ? ` ${name} is now the primary.` : ""}`;
}
