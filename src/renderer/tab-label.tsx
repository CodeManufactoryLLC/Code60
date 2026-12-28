import { useLayoutEffect, useRef } from "react";
import { spotlightAttributes } from "./agent-activity.js";
import type { ShownActivity } from "./inherited-activity.js";

/** Whether a label's text runs past its box and is cut off. */
export function labelClipped(label: { scrollWidth: number; clientWidth: number }): boolean {
  return label.scrollWidth > label.clientWidth;
}

interface Label extends Pick<HTMLElement, "scrollWidth" | "clientWidth" | "toggleAttribute"> {}

/**
 * Marks a label `data-clipped` while its text is cut off, and keeps that true as the tab it is in
 * changes width. Returns what stops watching.
 */
export function watchClippedLabel(label: Label, observe?: typeof ResizeObserver): () => void {
  const mark = () => void label.toggleAttribute("data-clipped", labelClipped(label));
  mark();
  if (!observe) return () => {};
  const observer = new observe(mark);
  observer.observe(label as Element);
  return () => observer.disconnect();
}

/**
 * A tab's title. Text that does not fit fades out at its end (see `.chat-tab-label[data-clipped]`)
 * instead of ending in an ellipsis, which would take the room of several letters. While the tab's
 * chat works, the title carries the spotlight (`shown`); the fade lies over it.
 */
export function TabLabel({
  text,
  shown,
  kept,
}: {
  text: string;
  shown?: ShownActivity;
  kept?: boolean | undefined;
}) {
  const label = useRef<HTMLSpanElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title or italic-to-bold change is measured again
  useLayoutEffect(() => {
    if (!label.current) return;
    return watchClippedLabel(
      label.current,
      typeof ResizeObserver === "function" ? ResizeObserver : undefined,
    );
  }, [text, kept]);
  return (
    <span className="chat-tab-label" ref={label} {...spotlightAttributes(shown)}>
      {text}
    </span>
  );
}
