import { expect, it, vi } from "vitest";
import { trackPinnedPrompt } from "./pinned-prompt.js";

it("tracks just the leading prompt across jumps, resizes and unmounts", () => {
  const edge = 72;
  let scroll = 0;
  let measured = 0;
  const viewport = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ top: edge }),
  });
  const children = Array.from({ length: 1024 }, (_, index) => {
    const top = () => edge + 24 + index * 200 - scroll;
    const style = new Map<string, string>();
    const bubble = {
      style: { setProperty: style.set.bind(style), removeProperty: style.delete.bind(style) },
      getBoundingClientRect: () => ({ top: Math.max(edge, top()) }),
    };
    return {
      getBoundingClientRect: () => {
        measured++;
        return { top: top() };
      },
      firstElementChild: { hasAttribute: () => index > 0, querySelector: () => bubble },
      progress: () => style.get("--prompt-pin"),
    };
  });
  let resize = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  try {
    const stop = trackPinnedPrompt(
      viewport as unknown as HTMLElement,
      { children } as unknown as HTMLElement,
    );
    const move = (to: number) => {
      measured = 0;
      scroll = to;
      viewport.dispatchEvent(new Event("scroll"));
      expect(measured).toBeLessThanOrEqual(11);
    };
    move(12);
    expect(children[0]?.progress()).toBeUndefined();
    move(900 * 200 + 12);
    expect(children[900]?.progress()).toBe("0.5");
    move(900 * 200 + 120);
    expect(children[900]?.progress()).toBe("1");
    scroll = 901 * 200 + 24;
    resize();
    expect(children[900]?.progress()).toBeUndefined();
    expect(children[901]?.progress()).toBe("1");
    stop();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(children[901]?.progress()).toBeUndefined();
    move(0);
    expect(measured).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
