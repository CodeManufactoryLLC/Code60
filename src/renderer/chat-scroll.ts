import { useCallback, useEffect, useRef, useState } from "react";
import { defaultTransitionTimes, useTransitionTimes } from "./transition-times.js";

interface ReadingPosition {
  following: boolean;
  top: number;
}

/** One retargetable animation, rather than a new native smooth scroll for every chunk. */
export function createChatScroll(
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight" | "clientWidth">,
  position: ReadingPosition,
  animate: () => boolean,
  response: () => number = () => defaultTransitionTimes.scrollResponse,
  layoutMoving: () => boolean = () => false,
) {
  let frame: number | undefined;
  let revealFrame: number | undefined;
  let previous = 0;
  let remainder = 0;
  let written = element.scrollTop;
  let layoutPending = false;
  let wasLayoutMoving = false;
  const settleLayout = () => {
    const moving = position.following && layoutMoving();
    // transitionend may clear the marker before the final resize is delivered.
    const settling = moving || (position.following && wasLayoutMoving);
    wasLayoutMoving = moving;
    return settling;
  };
  const geometry = () => `${element.clientWidth}:${element.clientHeight}:${element.scrollHeight}`;
  let measured = geometry();
  const bottom = () => Math.max(0, element.scrollHeight - element.clientHeight);
  const write = (top: number) => {
    element.scrollTop = top;
    written = element.scrollTop;
    position.top = written;
    layoutPending = false;
  };
  const cancelFollow = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    remainder = 0;
    layoutPending = false;
  };
  const cancel = () => {
    cancelFollow();
    if (revealFrame !== undefined) cancelAnimationFrame(revealFrame);
    revealFrame = undefined;
  };
  const tick = (now: number) => {
    frame = undefined;
    if (!position.following) return;
    const distance = bottom() - element.scrollTop;
    const duration = response();
    const settling = settleLayout();
    if (!animate() || duration <= 0 || settling || Math.abs(distance) <= 1) {
      write(bottom());
      return;
    }
    const elapsed = Math.min(64, Math.max(0, now - previous));
    previous = now;
    // Carry rounding error so very slow settings still move gradually on pixel-rounded viewports.
    const next = element.scrollTop + distance * (1 - Math.exp(-elapsed / duration)) + remainder;
    write(next);
    remainder = Math.abs(next - element.scrollTop) < 1 ? next - element.scrollTop : 0;
    frame = requestAnimationFrame(tick);
  };
  const update = (immediate = false) => {
    const nextGeometry = geometry();
    if (measured !== nextGeometry) layoutPending = true;
    measured = nextGeometry;
    const settling = settleLayout();
    if (!position.following) {
      cancelFollow();
      if (immediate) {
        cancel();
        write(position.top);
      }
    } else if (immediate || !animate() || response() <= 0 || settling) {
      cancel();
      write(bottom());
    } else if (frame === undefined && Math.abs(bottom() - element.scrollTop) > 1) {
      previous = performance.now();
      remainder = 0;
      frame = requestAnimationFrame(tick);
    } else if (frame === undefined) layoutPending = false;
  };
  return {
    update,
    finishLayout() {
      if (position.following) update(true);
    },
    pause() {
      cancel();
      wasLayoutMoving = false;
      position.following = false;
      position.top = element.scrollTop;
    },
    resume() {
      cancel();
      position.following = true;
      update();
    },
    reveal(top: number, duration = 0, valid: () => boolean = () => true) {
      cancel();
      wasLayoutMoving = false;
      position.following = false;
      write(top);
      if (duration <= 0 || !animate()) return;
      const started = performance.now();
      const reveal = (now: number) => {
        revealFrame = undefined;
        if (!valid()) return;
        write(top);
        if (animate() && now - started < duration) revealFrame = requestAnimationFrame(reveal);
      };
      revealFrame = requestAnimationFrame(reveal);
    },
    onScroll() {
      // Layout changes and our own frames are not user requests to stop following.
      // ResizeObserver can measure before the browser delivers its layout scroll.
      // Preserve follow until our next write; explicit input calls pause() first.
      if (position.following && (layoutPending || measured !== geometry())) {
        update();
        return;
      }
      const top = element.scrollTop;
      if (Math.abs(top - written) < 1) return;
      if (revealFrame !== undefined) cancel();
      const down = top > position.top;
      position.following = bottom() - top <= 2 || (down && bottom() - top < 80);
      position.top = top;
      written = top;
      if (position.following) update();
      else cancel();
    },
    dispose: cancel,
  };
}

/** Carbon mounts a restored thread asynchronously. Reveal the requested event
 * only when its custom response is present in this conversation's live embed. */
export function whenChatEventAppears(
  frame: HTMLElement | null,
  index: number,
  reveal: (node: HTMLElement) => void,
) {
  if (!frame) return;
  const find = () =>
    frame.querySelector<HTMLElement>(`.embedded-chat [data-event-index="${index}"]`);
  const existing = find();
  if (existing) {
    reveal(existing);
    return;
  }
  const observer = new MutationObserver(() => {
    const node = find();
    if (node) {
      observer.disconnect();
      reveal(node);
    }
  });
  observer.observe(frame, { childList: true, subtree: true });
  return () => observer.disconnect();
}

export function useChatScroll(active: boolean, key: string) {
  const { scrollResponse } = useTransitionTimes();
  const response = useRef(scrollResponse);
  response.current = scrollResponse;
  const scroll = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const onViewport = useCallback((node: HTMLDivElement) => {
    scroll.current = node;
    setViewport(node);
  }, []);
  const saved = useRef({ key, following: true, top: 0 });
  const controller = useRef<ReturnType<typeof createChatScroll> | null>(null);
  useEffect(() => {
    if (saved.current.key !== key) saved.current = { key, following: true, top: 0 };
    const element = viewport;
    if (!active || !element) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const inner = element.firstElementChild;
    const current = createChatScroll(
      element,
      saved.current,
      () => !media.matches && document.visibilityState === "visible",
      () => response.current,
      // Height already eases each frame. Applying a second easing would throw the status
      // below the viewport before scrolling caught up with it.
      () => inner?.querySelector("[data-layout-animating='true']") != null,
    );
    controller.current = current;
    // Initial history and returning to a conversation restore without replaying motion.
    current.update(true);
    const resize = new ResizeObserver(() => current.update());
    resize.observe(element);
    if (inner) resize.observe(inner);
    const root = element.getRootNode();
    const host = root instanceof ShadowRoot ? root.host : null;
    const mutations =
      typeof MutationObserver !== "undefined" ? new MutationObserver(() => current.update()) : null;
    if (inner) mutations?.observe(inner, { childList: true, subtree: true, characterData: true });
    if (host) mutations?.observe(host, { childList: true, subtree: true, characterData: true });
    const layoutEnded = (event: Event) => {
      if (
        event instanceof TransitionEvent &&
        event.target instanceof HTMLElement &&
        ((event.propertyName === "height" &&
          event.target.classList.contains("chat-message-layout")) ||
          (event.propertyName === "grid-template-rows" &&
            event.target.classList.contains("activity-details")))
      )
        // A missed frame can finish without any intermediate resize measurement.
        current.finishLayout();
    };
    inner?.addEventListener("transitionend", layoutEnded);
    const settle = () => current.update(true);
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0) current.pause();
      else if (
        event.deltaY > 0 &&
        !saved.current.following &&
        element.scrollHeight - element.clientHeight - element.scrollTop <= 2
      )
        current.resume();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (
        ["ArrowUp", "PageUp", "Home"].includes(event.key) ||
        (event.shiftKey && event.key === " ")
      )
        current.pause();
    };
    const pointer = (event: PointerEvent) => {
      if (event.target === element) current.pause();
    };
    element.addEventListener("scroll", current.onScroll);
    element.addEventListener("wheel", wheel, { passive: true });
    element.addEventListener("keydown", keyboard);
    element.addEventListener("pointerdown", pointer);
    element.addEventListener("touchstart", current.pause, { passive: true });
    media.addEventListener("change", settle);
    document.addEventListener("visibilitychange", settle);
    return () => {
      current.dispose();
      controller.current = null;
      resize.disconnect();
      mutations?.disconnect();
      inner?.removeEventListener("transitionend", layoutEnded);
      element.removeEventListener("scroll", current.onScroll);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("keydown", keyboard);
      element.removeEventListener("pointerdown", pointer);
      element.removeEventListener("touchstart", current.pause);
      media.removeEventListener("change", settle);
      document.removeEventListener("visibilitychange", settle);
    };
  }, [active, key, viewport]);
  useEffect(() => {
    controller.current?.update(scrollResponse === 0);
  }, [scrollResponse]);
  return {
    scroll,
    onViewport,
    pause: () => controller.current?.pause(),
    reveal: (top: number, duration: number, valid: () => boolean) =>
      controller.current?.reveal(top, duration, valid),
    resume: () => {
      saved.current.following = true;
      controller.current?.resume();
    },
  };
}
