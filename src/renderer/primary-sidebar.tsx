import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HistoryResizeHandle } from "./chat-history-panel.js";
import { loadChatHistoryWidth } from "./chat-history-width.js";

/**
 * One view of the Primary Sidebar: a list of places to go, chosen from the Activity Bar. `C` is
 * what the app hands every view (`PrimarySidebarViewContext`).
 */
export interface PrimarySidebarView<C> {
  /** Shown only with a database; without one the sidebar falls back to its first view. */
  needsDatabase?: boolean | undefined;
  /** Choosing it from the Activity Bar changes only the sidebar: the shown tab stays (O3). */
  leavesTab?: boolean | undefined;
  render(context: C): ReactNode;
}

/** The view that shows: the chosen one, or the first view when it needs a database and has none. */
export function shownView<Id extends string>(
  views: Readonly<Record<Id, PrimarySidebarView<never>>>,
  chosen: Id,
  database: string | null,
): Id {
  if (!views[chosen]?.needsDatabase || database) return chosen;
  return Object.keys(views)[0] as Id;
}

/** The views kept mounted: each one shown so far, in the order first shown. */
export function keepView<Id>(kept: readonly Id[], active: Id): readonly Id[] {
  return kept.includes(active) ? kept : [...kept, active];
}

/** What scrolls and can be found inside a view, light DOM and open shadow roots alike. */
export interface ScrollElement {
  scrollTop: number;
  scrollLeft: number;
  readonly children: ArrayLike<ScrollElement> | Iterable<ScrollElement>;
  readonly shadowRoot?: { readonly children: ArrayLike<ScrollElement> } | null;
}

/** An element that was scrolled, and where to. */
export interface ScrollMark {
  element: ScrollElement;
  top: number;
  left: number;
}

/** Every scrolled element under `root`, including inside web components' open shadow roots. */
export function recordScroll(root: ScrollElement): ScrollMark[] {
  const marks: ScrollMark[] = [];
  const visit = (element: ScrollElement) => {
    if (element.scrollTop || element.scrollLeft) {
      marks.push({ element, top: element.scrollTop, left: element.scrollLeft });
    }
    for (const child of Array.from(element.children)) visit(child);
    for (const child of Array.from(element.shadowRoot?.children ?? [])) visit(child);
  };
  visit(root);
  return marks;
}

/** Puts each element back where it was scrolled. True when every one took its old place. */
export function restoreScroll(marks: readonly ScrollMark[]): boolean {
  let all = true;
  for (const { element, top, left } of marks) {
    element.scrollTop = top;
    element.scrollLeft = left;
    if (element.scrollTop !== top || element.scrollLeft !== left) all = false;
  }
  return all;
}

/** Where a view lives: `node` holds its content, and goes into `slot` only while it shows. */
export interface ViewPlacement<N> {
  slot: { append(node: N): void };
  node: N & ScrollElement & { remove(): void };
  /** Where the view was scrolled when it last hid. */
  saved: { current: readonly ScrollMark[] };
  /** Runs once the next frame has laid out content that was still arriving. */
  later(run: () => void): unknown;
}

/**
 * Shows a view in its slot and returns the function that hides it again. A hidden view stays
 * mounted outside the document, so it keeps its own state (disclosures, search text, drafts) and
 * its DOM; only its scroll positions are lost on the way out, so they are recorded and restored.
 */
export function placeView<N>({ slot, node, saved, later }: ViewPlacement<N>): () => void {
  slot.append(node);
  if (!restoreScroll(saved.current)) later(() => restoreScroll(saved.current));
  return () => {
    saved.current = recordScroll(node);
    node.remove();
  };
}

/** A view's content: in a node of its own, put in the sidebar only while it shows. */
function KeptView({ id, active, children }: { id: string; active: boolean; children: ReactNode }) {
  const slot = useRef<HTMLDivElement>(null);
  const saved = useRef<readonly ScrollMark[]>([]);
  // Without a document (rendering to markup) there is nowhere to keep a hidden view.
  const [node] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  useLayoutEffect(() => {
    const into = slot.current;
    if (!active || !node || !into) return;
    return placeView({ slot: into, node, saved, later: requestAnimationFrame });
  }, [active, node]);
  if (node) {
    node.className = "primary-sidebar-view";
    node.dataset.primarySidebarView = id;
  }
  return (
    // The slot is empty while its view hides, so it needs no `hidden`: that would hide the view
    // before its scroll is recorded, and a hidden element reads as scrolled to the top.
    <div ref={slot} className="primary-sidebar-slot">
      {node
        ? createPortal(children, node)
        : active && (
            <div className="primary-sidebar-view" data-primary-sidebar-view={id}>
              {children}
            </div>
          )}
    </div>
  );
}

/**
 * The Primary Sidebar: the left column, which shows the one view the Activity Bar chose. Every
 * view shares its width, its resize handle and the header panel button that hides it. A view
 * stays mounted once shown, so switching back finds it as it was left: scrolled, expanded or
 * collapsed, searched.
 */
export function PrimarySidebar<Id extends string, C>({
  active,
  views,
  context,
}: {
  active: Id;
  views: Readonly<Record<Id, PrimarySidebarView<C>>>;
  context: C;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(loadChatHistoryWidth);
  const [resizing, setResizing] = useState(false);
  // Kept on purpose: a hidden view stays mounted, so whatever it registers stays live. While
  // Campaigns shows, Chat History's rows stay available to Commands and the next and previous
  // chat shortcuts, which act on chats wherever the sidebar is.
  const [kept, setKept] = useState<readonly Id[]>([active]);
  const shown = keepView(kept, active);
  if (shown !== kept) setKept(shown);
  return (
    <div
      ref={rail}
      className="chat-history-rail primary-sidebar"
      data-primary-sidebar={active}
      data-resizing={resizing || undefined}
      style={{ "--chat-history-width": `${width}px` } as CSSProperties}
    >
      {shown.map((id) => (
        <KeptView key={id} id={id} active={id === active}>
          {views[id].render(context)}
        </KeptView>
      ))}
      <HistoryResizeHandle
        rail={rail}
        label="Resize sidebar"
        width={width}
        onWidth={setWidth}
        onResizing={setResizing}
      />
    </div>
  );
}
