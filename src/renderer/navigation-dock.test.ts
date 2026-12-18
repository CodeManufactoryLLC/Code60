import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  chooseNavigationHidden,
  DOCKED_NAVIGATION_QUERY,
  mediaMatches,
  NAVIGATION_DOCK_BUTTON_ID,
  NAVIGATION_HIDDEN_KEY,
  readNavigationHidden,
  toggleDockedNavigation,
  useMediaQuery,
  useNavigationHidden,
  watchMedia,
  writeNavigationHidden,
} from "./navigation-dock.js";

const memory = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
};
const refusing = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

/** Shows what the two hooks start with. */
function Probe() {
  const docked = useMediaQuery(DOCKED_NAVIGATION_QUERY);
  const [hidden] = useNavigationHidden();
  return createElement("output", null, `${docked} ${hidden}`);
}

describe("the docked navigation's Hide sidebar choice", () => {
  it("is remembered in this browser, and shown when nothing says otherwise", () => {
    const storage = memory();
    expect(readNavigationHidden(storage)).toBe(false);
    writeNavigationHidden(true, storage);
    expect(storage.values.get(NAVIGATION_HIDDEN_KEY)).toBe("true");
    expect(readNavigationHidden(storage)).toBe(true);
    writeNavigationHidden(false, storage);
    expect(storage.values.has(NAVIGATION_HIDDEN_KEY)).toBe(false);
    expect(readNavigationHidden(storage)).toBe(false);
  });

  it("shows the navigation when the browser refuses storage, and keeps working", () => {
    expect(readNavigationHidden(refusing)).toBe(false);
    expect(() => writeNavigationHidden(true, refusing)).not.toThrow();
    expect(readNavigationHidden(undefined)).toBe(false);
    // A browser that refuses even to hand over its storage reads as no choice made.
    vi.stubGlobal("localStorage", undefined);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    try {
      expect(readNavigationHidden()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a new choice at once and remembers it", () => {
    const storage = memory();
    const show = vi.fn();
    chooseNavigationHidden(true, show, storage);
    expect(show).toHaveBeenCalledWith(true);
    expect(readNavigationHidden(storage)).toBe(true);
    chooseNavigationHidden(false, show, refusing);
    expect(show).toHaveBeenLastCalledWith(false);
  });
});

describe("toggleDockedNavigation", () => {
  const page = (focusInNavigation: boolean) => {
    const button = { focus: vi.fn() };
    const active = {};
    const navigation = { contains: (element: unknown) => focusInNavigation && element === active };
    return {
      button,
      page: {
        activeElement: active as Element,
        getElementById: (id: string) =>
          (id === "navigation-sidebar"
            ? navigation
            : id === NAVIGATION_DOCK_BUTTON_ID
              ? button
              : null) as HTMLElement | null,
      },
    };
  };

  it("hides a shown navigation and shows a hidden one", () => {
    const set = vi.fn();
    toggleDockedNavigation(false, set, page(false).page);
    expect(set).toHaveBeenLastCalledWith(true);
    toggleDockedNavigation(true, set, page(false).page);
    expect(set).toHaveBeenLastCalledWith(false);
  });

  it("hands focus to Show sidebar when it hides the navigation that has focus", () => {
    const inside = page(true);
    toggleDockedNavigation(false, vi.fn(), inside.page);
    expect(inside.button.focus).toHaveBeenCalled();
    const outside = page(false);
    toggleDockedNavigation(false, vi.fn(), outside.page);
    expect(outside.button.focus).not.toHaveBeenCalled();
    const showing = page(true);
    toggleDockedNavigation(true, vi.fn(), showing.page);
    expect(showing.button.focus).not.toHaveBeenCalled();
  });
});

describe("watching the window's width", () => {
  const fakeWindow = (initially: boolean) => {
    const listeners = new Set<() => void>();
    const media = {
      matches: initially,
      addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
    };
    return {
      listeners,
      resize(matches: boolean) {
        media.matches = matches;
        for (const listener of listeners) listener();
      },
      view: { matchMedia: () => media } as unknown as Pick<Window, "matchMedia">,
    };
  };

  it("says whether the query matches now, and no where there is no window", () => {
    expect(mediaMatches(DOCKED_NAVIGATION_QUERY, fakeWindow(true).view)).toBe(true);
    expect(mediaMatches(DOCKED_NAVIGATION_QUERY, fakeWindow(false).view)).toBe(false);
    expect(mediaMatches(DOCKED_NAVIGATION_QUERY, undefined)).toBe(false);
  });

  it("reports the match at once and on each change, until stopped", () => {
    const window = fakeWindow(false);
    const seen: boolean[] = [];
    const stop = watchMedia(DOCKED_NAVIGATION_QUERY, (matches) => seen.push(matches), window.view);
    window.resize(true);
    stop();
    window.resize(false);
    expect(seen).toEqual([false, true]);
    expect(window.listeners.size).toBe(0);
    expect(() => watchMedia(DOCKED_NAVIGATION_QUERY, () => {}, undefined)()).not.toThrow();
  });

  it("starts a component docked or not from the window, and shown unless hidden before", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    vi.stubGlobal("localStorage", memory());
    writeNavigationHidden(true);
    try {
      expect(renderToStaticMarkup(createElement(Probe))).toBe("<output>true true</output>");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
