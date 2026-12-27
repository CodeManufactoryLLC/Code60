/** What the settler needs of a chat row element. */
type Row = Pick<Element, "hasAttribute" | "setAttribute" | "removeAttribute" | "isConnected">;
type Observer = Pick<ResizeObserver, "observe" | "unobserve" | "disconnect">;
type Observe = (callback: (entries: readonly { target: Row; width: number }[]) => void) => Observer;

export interface IntersectEntry {
  target: Row;
  isIntersecting: boolean;
  /** False while the scrollport has zero size (for example, a hidden conversation tab). */
  active: boolean;
}

export type Intersect = (
  root: Element,
  callback: (entries: readonly IntersectEntry[]) => void,
) => Observer;

/** Marks a row whose finished content can be skipped while it is off-screen. */
export const SETTLED = "data-settled";
/** Set by the transcript on rows whose content no longer changes. */
export const FINISHED = "data-finished";
/** Marks a row outside the scrollport's proximity margin, so only off-screen rows take containment. */
export const OFFSCREEN = "data-offscreen";
/** Distance outside the scrollport within which rows stay uncontained before entering view. */
export const OFFSCREEN_MARGIN = "600px 0px";

/**
 * Lets the browser skip off-screen finished chat rows (`content-visibility: auto`) without moving
 * anything. A skipped row is sized by the last size it was laid out at (`contain-intrinsic-size:
 * auto`), so a row is marked settled only once it is finished and has been laid out at least
 * once: until then its size would be a guess, and replacing a guess above the reader is a jump.
 * Rows in or near the scrollport drop `data-offscreen` so they never carry paint containment
 * while visible, preventing subpixel paint-snapping shifts or clipped controls on hover or focus.
 * A new column width makes every remembered size stale, so all rows are laid out once again.
 */
export function createRowSettler(observe: Observe, intersect?: Intersect) {
  // Rows laid out at least once whose content may still change, such as the streaming reply.
  const waiting = new Set<Row>();
  const settled = new Set<Row>();
  const mounted = new Set<Row>();
  let proximity: Observer | undefined;
  let width: number | undefined;
  const settle = (row: Row) => {
    waiting.delete(row);
    rows.unobserve(row as Element);
    row.setAttribute(SETTLED, "");
    settled.add(row);
  };
  // A first observation arrives after the row's first layout, which is when its size is known.
  const rows = observe((entries) => {
    for (const { target, width: laidOut } of entries) {
      // A row in a hidden conversation has no layout yet; it is reported again once it shows.
      if (!target.isConnected || laidOut === 0) continue;
      if (target.hasAttribute(FINISHED)) settle(target);
      else waiting.add(target);
    }
  });
  const list = observe((entries) => {
    for (const entry of entries) {
      // A hidden conversation measures zero wide; its rows keep their sizes for when it shows.
      if (entry.width === 0) continue;
      if (width !== undefined && entry.width !== width) {
        for (const row of settled) {
          row.removeAttribute(SETTLED);
          rows.observe(row as Element);
        }
        settled.clear();
      }
      width = entry.width;
    }
  });
  return {
    /** Ref for the scrollport, whose proximity decides which settled rows may be skipped. */
    viewport(node: Element | null) {
      proximity?.disconnect();
      proximity = undefined;
      if (!node || !intersect) {
        for (const row of mounted) row.removeAttribute(OFFSCREEN);
        return;
      }
      proximity = intersect(node, (entries) => {
        for (const { target, isIntersecting, active } of entries) {
          if (!target.isConnected || !active) continue;
          if (isIntersecting) target.removeAttribute(OFFSCREEN);
          else target.setAttribute(OFFSCREEN, "");
        }
      });
      for (const row of mounted) proximity.observe(row as Element);
    },
    /** Ref for the row list, whose width decides whether remembered sizes still hold. */
    list(node: Element | null) {
      list.disconnect();
      width = undefined;
      if (node) list.observe(node);
    },
    /** Ref for each row; stable, so React calls it only when the row mounts and unmounts. */
    row(node: Element | null) {
      if (!node) return;
      mounted.add(node);
      rows.observe(node);
      proximity?.observe(node);
      return () => {
        mounted.delete(node);
        rows.unobserve(node);
        proximity?.unobserve(node);
        waiting.delete(node);
        settled.delete(node);
      };
    },
    /** After each render: rows that finished since they were laid out settle now. */
    update() {
      for (const row of waiting) if (row.hasAttribute(FINISHED)) settle(row);
    },
    disconnect() {
      rows.disconnect();
      list.disconnect();
      proximity?.disconnect();
      proximity = undefined;
      waiting.clear();
      settled.clear();
      mounted.clear();
    },
  };
}

/** The browser's observer, reporting each row's laid-out inline size. */
export const resizeObserve: Observe = (callback) =>
  new ResizeObserver((entries) =>
    callback(
      entries.map((entry) => ({
        target: entry.target,
        width: entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width,
      })),
    ),
  );

/** The browser's observer, reporting whether each row is within `OFFSCREEN_MARGIN` of `root`. */
export const intersectionObserve: Intersect = (root, callback) =>
  new IntersectionObserver(
    (entries) =>
      callback(
        entries.map((entry) => ({
          target: entry.target,
          isIntersecting: entry.isIntersecting,
          active:
            entry.rootBounds !== null &&
            (entry.rootBounds.width > 0 || entry.rootBounds.height > 0),
        })),
      ),
    { root, rootMargin: OFFSCREEN_MARGIN },
  );
