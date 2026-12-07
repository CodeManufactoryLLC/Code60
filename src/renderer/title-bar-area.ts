/**
 * The space the native window controls take at the top of the desktop window, published as the
 * `--titlebar-*` custom properties.
 *
 * The browser offers the same numbers as `env(titlebar-area-*)`, but the width among them changes
 * with every step of a window resize, and a changed environment variable makes the browser restyle
 * every element on the page. The insets derived from them stay the same while the window resizes,
 * so they are worked out here and written only when they differ.
 */

export interface TitleBarInsets {
  left: number;
  right: number;
  height: number;
}

interface TitleBarRect {
  x: number;
  width: number;
  height: number;
}

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): TitleBarRect;
}

interface TitleBarHost {
  readonly innerWidth: number;
  readonly navigator: object;
  addEventListener(type: "resize", listener: () => void): void;
  removeEventListener(type: "resize", listener: () => void): void;
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(handle: number): void;
}

interface PropertyTarget {
  setProperty(name: string, value: string): void;
}

const NO_INSETS: TitleBarInsets = { left: 0, right: 0, height: 0 };

/** The insets that keep content clear of the window controls, in whole pixels. */
export function titleBarInsets(
  overlay: { visible: boolean; rect: TitleBarRect } | undefined,
  viewportWidth: number,
): TitleBarInsets {
  if (!overlay?.visible) return NO_INSETS;
  const { x, width, height } = overlay.rect;
  return {
    left: Math.max(0, Math.round(x)),
    right: Math.max(0, Math.round(viewportWidth - x - width)),
    height: Math.max(0, Math.round(height)),
  };
}

/**
 * Keeps the `--titlebar-*` properties on `style` in step with the window controls overlay. Returns
 * a function that stops watching. Does nothing where the browser has no overlay.
 */
export function watchTitleBarArea(host: TitleBarHost, style: PropertyTarget): () => void {
  const overlay = (host.navigator as { windowControlsOverlay?: WindowControlsOverlay })
    .windowControlsOverlay;
  if (!overlay) return () => {};
  let written = NO_INSETS;
  const write = () => {
    const next = titleBarInsets(
      { visible: overlay.visible, rect: overlay.getTitlebarAreaRect() },
      host.innerWidth,
    );
    if (next.left !== written.left) style.setProperty("--titlebar-left", `${next.left}px`);
    if (next.right !== written.right) style.setProperty("--titlebar-right", `${next.right}px`);
    if (next.height !== written.height) style.setProperty("--titlebar-height", `${next.height}px`);
    written = next;
  };
  // The overlay's rectangle and the window's width arrive separately while the window resizes, so
  // reading them inside either event can pair a new one with an old one. By the next frame both
  // have settled.
  let frame: number | undefined;
  const update = () => {
    frame ??= host.requestAnimationFrame(() => {
      frame = undefined;
      write();
    });
  };
  write();
  overlay.addEventListener("geometrychange", update);
  host.addEventListener("resize", update);
  return () => {
    overlay.removeEventListener("geometrychange", update);
    host.removeEventListener("resize", update);
    if (frame !== undefined) host.cancelAnimationFrame(frame);
  };
}
