import { useEffect, useRef } from "react";

/** The thumb never shrinks below this, however long the content (matches the stylesheet). */
const MINIMUM_THUMB = 32;

export interface ThumbGeometry {
  /** Thumb length along the track. */
  size: number;
  /** Distance from the track's start to the thumb's start. */
  offset: number;
}

/** The thumb for a scroll position, or null while everything fits and there is nothing to scroll. */
export function thumbGeometry(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): ThumbGeometry | null {
  if (clientHeight <= 0 || scrollHeight <= clientHeight + 1) return null;
  const size = Math.min(
    clientHeight,
    Math.max(MINIMUM_THUMB, (clientHeight * clientHeight) / scrollHeight),
  );
  const range = scrollHeight - clientHeight;
  const top = Math.min(Math.max(scrollTop, 0), range);
  return { size, offset: (top / range) * (clientHeight - size) };
}

/** How far the content scrolls for each pixel the thumb is dragged. */
export function dragRatio(scrollHeight: number, clientHeight: number, thumb: number): number {
  const travel = clientHeight - thumb;
  return travel <= 0 ? 0 : (scrollHeight - clientHeight) / travel;
}

/**
 * Draws a scrollbar over a scroll area instead of beside it. The area keeps no gutter, so what it
 * holds runs to its edge and the scrollbar sits on top of that edge strip, which the content leaves
 * clear with its own padding (`--overlay-scrollbar-size`). Scrolling itself stays native: wheel,
 * keys and touch still move the area; this only draws the thumb, drags it and pages on a track
 * click. Returns what stops it.
 */
export function attachOverlayScrollbar(
  scroller: HTMLElement,
  track: HTMLElement,
  thumb: HTMLElement,
): () => void {
  let geometry: ThumbGeometry | null = null;
  const update = () => {
    const { scrollTop, scrollHeight, clientHeight } = scroller;
    geometry = thumbGeometry(scrollTop, scrollHeight, clientHeight);
    track.toggleAttribute("hidden", geometry === null);
    if (!geometry) return;
    track.style.blockSize = `${clientHeight}px`;
    thumb.style.blockSize = `${geometry.size}px`;
    thumb.style.transform = `translateY(${geometry.offset}px)`;
  };
  // A size change of the area or of anything in it can add or remove the need to scroll.
  const resize = new ResizeObserver(update);
  const watch = () => {
    resize.disconnect();
    resize.observe(scroller);
    for (const child of scroller.children) if (child !== track.parentElement) resize.observe(child);
    update();
  };
  const children = new MutationObserver(watch);
  children.observe(scroller, { childList: true });
  scroller.addEventListener("scroll", update, { passive: true });
  watch();

  let drag: { startY: number; startTop: number } | undefined;
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || !geometry) return;
    event.preventDefault();
    thumb.setPointerCapture(event.pointerId);
    thumb.toggleAttribute("data-dragging", true);
    drag = { startY: event.clientY, startTop: scroller.scrollTop };
  };
  const move = (event: PointerEvent) => {
    if (!drag || !geometry) return;
    const { scrollHeight, clientHeight } = scroller;
    scroller.scrollTop =
      drag.startTop +
      (event.clientY - drag.startY) * dragRatio(scrollHeight, clientHeight, geometry.size);
  };
  const up = () => {
    drag = undefined;
    thumb.toggleAttribute("data-dragging", false);
  };
  // A click on the bare track pages toward it, as a native scrollbar does.
  const page = (event: PointerEvent) => {
    if (event.target !== track || event.button !== 0 || !geometry) return;
    const above = event.clientY < thumb.getBoundingClientRect().top;
    scroller.scrollTop += (above ? -0.9 : 0.9) * scroller.clientHeight;
  };
  thumb.addEventListener("pointerdown", down);
  thumb.addEventListener("pointermove", move);
  thumb.addEventListener("pointerup", up);
  thumb.addEventListener("pointercancel", up);
  track.addEventListener("pointerdown", page);
  return () => {
    resize.disconnect();
    children.disconnect();
    scroller.removeEventListener("scroll", update);
    thumb.removeEventListener("pointerdown", down);
    thumb.removeEventListener("pointermove", move);
    thumb.removeEventListener("pointerup", up);
    thumb.removeEventListener("pointercancel", up);
    track.removeEventListener("pointerdown", page);
  };
}

/**
 * The first child of a scroll area marked `data-overlay-scroll`: a zero-height anchor that stays
 * at the top of the visible part, holding the track and thumb that draw over it. Where the page
 * keeps its own scrollbars (high-contrast colors), the stylesheet hides it and the area's own
 * scrollbar stays.
 */
export function OverlayScrollbar() {
  const anchor = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = anchor.current?.parentElement;
    if (!scroller || !track.current || !thumb.current) return;
    return attachOverlayScrollbar(scroller, track.current, thumb.current);
  }, []);
  return (
    <div className="overlay-scrollbar" ref={anchor} aria-hidden="true">
      <div className="overlay-scrollbar-track" ref={track} hidden>
        <div className="overlay-scrollbar-thumb" ref={thumb} />
      </div>
    </div>
  );
}
