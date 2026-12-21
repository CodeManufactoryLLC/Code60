import { resizeSizes, type SashGeometry, sashKeyResize } from "./mission-control-geometry.js";
import type { SashHandle, SashHandlers } from "./monaco-sash.js";

export type SashFactory = (
  container: HTMLElement,
  initial: SashGeometry,
  handlers: SashHandlers,
) => SashHandle;

export type ResizeSplit = (splitId: string, sizes: number[], phase: "preview" | "commit") => void;

/**
 * Keeps one sash per split boundary in step with the workbench geometry: it updates sashes that
 * stay, replaces any whose orientation flips, and disposes those that go. A pointer drag resizes
 * from the sizes captured when it began, so the sash tracks the pointer instead of compounding.
 * The factory is injected so this runs in tests without Monaco's window-bound modules.
 */
export class WorkbenchSashes {
  private readonly live = new Map<string, { handle: SashHandle; orientation: string }>();
  private specs = new Map<string, SashGeometry>();
  private drag: { start: SashGeometry; sizes: number[] } | null = null;
  private frame: number | null = null;

  constructor(private readonly resize: ResizeSplit) {}

  sync(container: HTMLElement, factory: SashFactory, sashes: readonly SashGeometry[]): void {
    this.specs = new Map(sashes.map((sash) => [sash.id, sash]));
    for (const [id, entry] of this.live) {
      const next = this.specs.get(id);
      if (!next || next.orientation !== entry.orientation) {
        if (this.drag?.start.id === id) this.cancelDrag();
        entry.handle.dispose();
        this.live.delete(id);
      }
    }
    for (const sash of sashes) {
      const existing = this.live.get(sash.id);
      if (existing) {
        existing.handle.update(sash);
        continue;
      }
      const handle = factory(container, sash, this.handlers(sash));
      this.live.set(sash.id, { handle, orientation: sash.orientation });
    }
  }

  private cancelDrag(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.drag = null;
  }

  dispose(): void {
    this.cancelDrag();
    for (const entry of this.live.values()) entry.handle.dispose();
    this.live.clear();
  }

  private handlers(initial: SashGeometry): SashHandlers {
    const current = () => this.specs.get(initial.id) ?? initial;
    const apply = (sizes: number[] | null) => {
      if (!sizes) return;
      this.cancelDrag();
      this.resize(current().splitId, sizes, "commit");
    };
    return {
      drag: (delta) => {
        if (this.drag && this.drag.start.id !== initial.id) return;
        const start = this.drag?.start ?? current();
        const sizes = resizeSizes(start.sizes, start.mins, start.index, delta);
        // Past a minimum the pointer can keep moving while the divider stays put.
        if (this.drag?.sizes[start.index] === sizes[start.index]) return;
        this.drag = { start, sizes };
        // Pointer events can outpace paint. Preview only the last move in each frame.
        if (this.frame !== null) return;
        this.frame = requestAnimationFrame(() => {
          this.frame = null;
          if (this.drag) this.resize(start.splitId, this.drag.sizes, "preview");
        });
      },
      end: () => {
        // Release can arrive before the scheduled preview.
        if (this.drag?.start.id === initial.id) apply(this.drag.sizes);
      },
      reset: () => apply(sashKeyResize(current(), "Enter", false)),
      key: (event) => {
        const sizes = sashKeyResize(current(), event.key, event.shiftKey);
        if (!sizes) return;
        event.preventDefault();
        apply(sizes);
      },
    };
  }
}
