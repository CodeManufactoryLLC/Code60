import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  chooseNavigationHidden,
  NAVIGATION_DOCK_BUTTON_ID,
  NAVIGATION_HIDDEN_KEY,
  readNavigationHidden,
  SIDEBAR_ID,
  toggleDockedNavigation,
  useNavigationHidden,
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

/** Shows what the hook starts with. */
function Probe() {
  const [hidden] = useNavigationHidden();
  return createElement("output", null, `${hidden}`);
}

describe("the sidebar's Hide sidebar choice", () => {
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
          (id === SIDEBAR_ID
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

describe("the sidebar on first run and after an upgrade", () => {
  it("is open, even where the retired navigation column was hidden", () => {
    const storage = memory();
    storage.setItem("code60.navigation.hidden", "true");
    expect(NAVIGATION_HIDDEN_KEY).not.toBe("code60.navigation.hidden");
    expect(readNavigationHidden(storage)).toBe(false);
  });

  it("starts a component shown unless the person hid it before", () => {
    vi.stubGlobal("localStorage", memory());
    try {
      expect(renderToStaticMarkup(createElement(Probe))).toBe("<output>false</output>");
      writeNavigationHidden(true);
      expect(renderToStaticMarkup(createElement(Probe))).toBe("<output>true</output>");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
