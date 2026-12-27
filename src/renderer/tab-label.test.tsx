import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { labelClipped, TabLabel, watchClippedLabel } from "./tab-label.js";

function label(scrollWidth: number, clientWidth: number) {
  const attributes = new Set<string>();
  return {
    scrollWidth,
    clientWidth,
    attributes,
    toggleAttribute(name: string, force?: boolean) {
      if (force) attributes.add(name);
      else attributes.delete(name);
      return Boolean(force);
    },
  };
}

describe("tab titles", () => {
  it("is clipped only when its text is wider than its box", () => {
    expect(labelClipped({ scrollWidth: 120, clientWidth: 100 })).toBe(true);
    expect(labelClipped({ scrollWidth: 100, clientWidth: 100 })).toBe(false);
  });

  it("marks a title that is cut off, and again each time its tab changes width", () => {
    const element = label(200, 100);
    let resized: (() => void) | undefined;
    const disconnect = vi.fn();
    class Observer {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe = vi.fn();
      disconnect = disconnect;
    }
    const stop = watchClippedLabel(element as never, Observer as never);
    expect(element.attributes.has("data-clipped")).toBe(true);
    // The tab grows enough to show the whole title: the fade goes.
    element.clientWidth = 200;
    resized?.();
    expect(element.attributes.has("data-clipped")).toBe(false);
    element.clientWidth = 150;
    resized?.();
    expect(element.attributes.has("data-clipped")).toBe(true);
    stop();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("still marks a title where nothing can watch its size", () => {
    const element = label(200, 100);
    watchClippedLabel(element as never)();
    expect(element.attributes.has("data-clipped")).toBe(true);
  });

  it("renders the title as the tab strip always did", () => {
    expect(renderToStaticMarkup(<TabLabel text="Worktree Manager" />)).toBe(
      '<span class="chat-tab-label">Worktree Manager</span>',
    );
  });
});
