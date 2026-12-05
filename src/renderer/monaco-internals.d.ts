// Monaco ships VS Code's Sash without public types. Declare only what monaco-sash.ts calls, so a
// Monaco upgrade that changes it fails type checking and the shape test in one place.
declare module "monaco-editor/base/browser/ui/sash/sash.js" {
  interface Disposable {
    dispose(): void;
  }
  type Event<T> = (listener: (event: T) => void) => Disposable;
  interface SashEvent {
    startX: number;
    currentX: number;
    startY: number;
    currentY: number;
    altKey: boolean;
  }
  interface SashLayoutProvider {
    getVerticalSashLeft(sash: Sash): number;
    getVerticalSashTop?(sash: Sash): number;
    getVerticalSashHeight?(sash: Sash): number;
    getHorizontalSashTop(sash: Sash): number;
    getHorizontalSashLeft?(sash: Sash): number;
    getHorizontalSashWidth?(sash: Sash): number;
  }
  /** 0 is a vertical sash (resizes left and right), 1 a horizontal one. */
  export class Sash implements Disposable {
    constructor(
      container: HTMLElement,
      layoutProvider: SashLayoutProvider,
      options: { orientation: 0 | 1; size?: number },
    );
    readonly el: HTMLElement;
    readonly onDidStart: Event<SashEvent>;
    readonly onDidChange: Event<SashEvent>;
    readonly onDidEnd: Event<void>;
    readonly onDidReset: Event<void>;
    layout(): void;
    dispose(): void;
  }
}
