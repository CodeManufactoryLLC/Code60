import { resizeSizes, type SashGeometry, sashKeyResize } from "./mission-control-geometry.js";
import type { SashHandle, SashHandlers } from "./monaco-sash.js";

export type SashFactory = (
  container: HTMLElement,
  initial: SashGeometry,
  handlers: SashHandlers,
) => SashHandle;

/**
 * Keeps one sash per split boundary in step with the workbench geometry: it updates sashes that
 * stay, replaces any whose orientation flips, and disposes those that go. A pointer drag resizes
 * from the sizes captured when it began, so the sash tracks the pointer instead of compounding.
 * The factory is injected so this runs in tests without Monaco's window-bound modules.
 */
export class WorkbenchSashes {
  private readonly live = new Map<string, { handle: SashHandle; orientation: string }>();
  private specs = new Map<string, SashGeometry>();
  private dragStart: SashGeometry | null = null;

  constructor(private readonly resize: (splitId: string, sizes: number[]) => void) {}

  sync(container: HTMLElement, factory: SashFactory, sashes: readonly SashGeometry[]): void {
    this.specs = new Map(sashes.map((sash) => [sash.id, sash]));
    for (const [id, entry] of this.live) {
      const next = this.specs.get(id);
      if (!next || next.orientation !== entry.orientation) {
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

  dispose(): void {
    for (const entry of this.live.values()) entry.handle.dispose();
    this.live.clear();
  }

  private handlers(initial: SashGeometry): SashHandlers {
    const current = () => this.specs.get(initial.id) ?? initial;
    const apply = (sizes: number[] | null) => {
      if (sizes) this.resize(current().splitId, sizes);
    };
    return {
      drag: (delta) => {
        this.dragStart ??= current();
        const start = this.dragStart;
        apply(resizeSizes(start.sizes, start.mins, start.index, delta));
      },
      end: () => {
        this.dragStart = null;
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
