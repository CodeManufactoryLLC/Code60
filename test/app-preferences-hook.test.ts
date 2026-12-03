import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import { useAppPreferences } from "../src/renderer/app-preferences.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

function stubPage(saved: Record<string, string> = {}) {
  const store = new Map(Object.entries(saved));
  const properties = new Map<string, string>();
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      fontSize: "",
      setProperty: (name: string, value: string) => properties.set(name, value),
      removeProperty: (name: string) => properties.delete(name),
    },
  };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", {
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  return { store, properties, root };
}

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

describe("TokenVision preferences", () => {
  it("starts off with no custom colors and marks the page", () => {
    const page = stubPage();
    const preferences = harness().render(() => useAppPreferences());
    expect(preferences.tokenVision).toBe(false);
    expect(preferences.tokenVisionColors).toEqual({ light: null, dark: null });
    expect(page.root.dataset.tokenVision).toBe("off");
    expect(page.store.get("code60.tokenVision")).toBe("off");
    expect(page.properties.has("--token-vision-light")).toBe(false);
  });

  it("restores saved state and keeps each mode's color apart", () => {
    const page = stubPage({
      "code60.tokenVision": "on",
      "code60.tokenVisionColors": JSON.stringify({ light: "#123456", dark: null }),
    });
    const render = () => harness().render(() => useAppPreferences());
    const first = render();
    expect(first.tokenVision).toBe(true);
    expect(page.root.dataset.tokenVision).toBe("on");
    expect(page.properties.get("--token-vision-light")).toBe("#123456");
    expect(page.properties.has("--token-vision-dark")).toBe(false);

    first.setTokenVisionColor("dark", "#abcdef");
    render().setTokenVisionColor("light", null);
    const next = render();
    expect(next.tokenVisionColors).toEqual({ light: null, dark: "#abcdef" });
    expect(page.properties.has("--token-vision-light")).toBe(false);
    expect(page.properties.get("--token-vision-dark")).toBe("#abcdef");
    expect(JSON.parse(page.store.get("code60.tokenVisionColors") ?? "{}")).toEqual({
      light: null,
      dark: "#abcdef",
    });

    next.setTokenVision(false);
    render();
    expect(page.root.dataset.tokenVision).toBe("off");
    expect(page.store.get("code60.tokenVision")).toBe("off");
  });
});
