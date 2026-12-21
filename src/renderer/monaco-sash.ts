import { Sash } from "monaco-editor/base/browser/ui/sash/sash.js";
import { type SashGeometry, sashAttributes } from "./mission-control-geometry.js";

/**
 * The one seam onto Monaco's internal Sash (VS Code's pointer, touch and hover handling for
 * split resizing). It is loaded on demand so server rendering and tests never touch Monaco's
 * window-bound modules. Monaco's sash is pointer-only, so it is also given the ARIA
 * window-splitter role and a key handler.
 */

export interface SashHandlers {
  /** Pointer drag, as pixels from where it started along the resize axis. */
  drag(delta: number): void;
  end(): void;
  reset(): void;
  key(event: KeyboardEvent): void;
}

export interface SashHandle {
  update(next: SashGeometry): void;
  dispose(): void;
}

function decorate(element: HTMLElement, sash: SashGeometry): void {
  for (const [name, value] of Object.entries(sashAttributes(sash))) {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  }
}

export function createSash(
  container: HTMLElement,
  initial: SashGeometry,
  handlers: SashHandlers,
): SashHandle {
  let current = initial;
  const vertical = initial.orientation === "vertical";
  const sash = new Sash(
    container,
    {
      getVerticalSashLeft: () => current.position,
      getVerticalSashTop: () => current.start,
      getVerticalSashHeight: () => current.length,
      getHorizontalSashTop: () => current.position,
      getHorizontalSashLeft: () => current.start,
      getHorizontalSashWidth: () => current.length,
    },
    { orientation: vertical ? 0 : 1 },
  );
  const onKey = (event: KeyboardEvent) => handlers.key(event);
  const subscriptions = [
    sash.onDidChange((event) =>
      handlers.drag(vertical ? event.currentX - event.startX : event.currentY - event.startY),
    ),
    sash.onDidEnd(() => handlers.end()),
    sash.onDidReset(() => handlers.reset()),
  ];
  sash.el.addEventListener("keydown", onKey);
  decorate(sash.el, current);
  return {
    update(next) {
      const moved =
        next.position !== current.position ||
        next.start !== current.start ||
        next.length !== current.length;
      current = next;
      decorate(sash.el, next);
      if (moved) sash.layout();
    },
    dispose() {
      sash.el.removeEventListener("keydown", onKey);
      for (const subscription of subscriptions) subscription.dispose();
      sash.dispose();
      sash.el.remove();
    },
  };
}
