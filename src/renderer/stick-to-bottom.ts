import { useCallback, useLayoutEffect, useRef, useState } from "react";

export interface ReadingPosition {
  /** Following the newest content. */
  pinned: boolean;
  top: number;
}

/**
 * Follow the newest content only while the reader is at the bottom. Writes are
 * immediate: there is no easing to fall behind a stream or fight a manual scroll.
 */
export function createStickToBottom(
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
  position: ReadingPosition,
  changed: (pinned: boolean) => void = () => {},
) {
  let written = element.scrollTop;
  const bottom = () => Math.max(0, element.scrollHeight - element.clientHeight);
  const write = (top: number) => {
    element.scrollTop = top;
    written = element.scrollTop;
    position.top = written;
  };
  const pinned = (value: boolean) => {
    if (position.pinned === value) return;
    position.pinned = value;
    changed(value);
  };
  return {
    /** Content or the viewport changed size. */
    update() {
      if (position.pinned) write(bottom());
    },
    /** A hidden viewport loses its offset; put the reader back where they were. */
    restore() {
      write(position.pinned ? bottom() : position.top);
    },
    onScroll() {
      const top = element.scrollTop;
      // Our own writes and layout clamping are not a reader's request.
      if (Math.abs(top - written) < 1) return;
      written = top;
      position.top = top;
      pinned(bottom() - top <= 2);
    },
    pin() {
      pinned(true);
      write(bottom());
    },
    unpin() {
      position.top = element.scrollTop;
      written = position.top;
      pinned(false);
    },
  };
}

/** One native scroll container per conversation; `key` scopes the remembered position. */
export function useStickToBottom(active: boolean, key: string) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const [pinned, setPinned] = useState(true);
  const saved = useRef({ key, pinned: true, top: 0 });
  const controller = useRef<ReturnType<typeof createStickToBottom> | null>(null);
  // Before paint, so a conversation opens at its reading position without a visible jump.
  useLayoutEffect(() => {
    if (saved.current.key !== key) saved.current = { key, pinned: true, top: 0 };
    setPinned(saved.current.pinned);
    if (!active || !viewport) return;
    const current = createStickToBottom(viewport, saved.current, setPinned);
    controller.current = current;
    current.restore();
    const resize = new ResizeObserver(() => current.update());
    resize.observe(viewport);
    if (content) resize.observe(content);
    viewport.addEventListener("scroll", current.onScroll, { passive: true });
    return () => {
      controller.current = null;
      resize.disconnect();
      viewport.removeEventListener("scroll", current.onScroll);
    };
  }, [active, key, viewport, content]);
  const pin = useCallback(() => {
    saved.current.pinned = true;
    setPinned(true);
    controller.current?.pin();
  }, []);
  const unpin = useCallback(() => controller.current?.unpin(), []);
  const sync = useCallback(() => controller.current?.update(), []);
  return { viewport: setViewport, content: setContent, pinned, pin, unpin, sync };
}
