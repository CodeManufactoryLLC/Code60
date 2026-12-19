import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type FactoryAppearance, useFactoryAppearance } from "./factory-appearance.js";
import { FactoryAppearanceSetting } from "./factory-appearance-setting.js";

// The hook runs outside React: its state and its one effect are recorded here.
const hooks = vi.hoisted(() => ({
  value: undefined as unknown,
  effect: undefined as (() => undefined | (() => void)) | undefined,
  wallpaper: undefined as string | undefined,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    if (hooks.value === undefined)
      hooks.value = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [
      hooks.value,
      (next: unknown) => {
        hooks.value =
          typeof next === "function" ? (next as (v: unknown) => unknown)(hooks.value) : next;
      },
    ];
  },
  useEffect: (effect: () => undefined | (() => void)) => {
    hooks.effect = effect;
  },
}));
vi.mock("./factory-wallpaper.js", () => ({ useFactoryWallpaper: () => hooks.wallpaper }));

let data: Map<string, string>;

beforeEach(() => {
  data = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  vi.stubGlobal("window", new EventTarget());
});

afterEach(() => {
  hooks.value = undefined;
  hooks.effect = undefined;
  hooks.wallpaper = undefined;
  vi.unstubAllGlobals();
});

const current = () => hooks.value as FactoryAppearance;
const storage = (key: string | null) => Object.assign(new Event("storage"), { key });

it("follows changes made in this window and in others, until it lets go", () => {
  expect(useFactoryAppearance()).toEqual({ transparency: 0, blur: 3, opacity: 42 });
  const release = hooks.effect?.();

  // This window: the event carries the value, so a value storage refused still shows.
  window.dispatchEvent(
    new CustomEvent("code60.factoryAppearance.changed", {
      detail: { key: "code60.factoryWallpaperTransparency", value: 35 },
    }),
  );
  window.dispatchEvent(
    new CustomEvent("code60.factoryAppearance.changed", {
      detail: { key: "code60.factoryGlassBlur", value: 9 },
    }),
  );
  window.dispatchEvent(
    new CustomEvent("code60.factoryAppearance.changed", {
      detail: { key: "code60.somethingElse", value: 1 },
    }),
  );
  expect(current()).toEqual({ transparency: 35, blur: 9, opacity: 42 });

  // Another window: the value is read again from storage, for its own keys or a clear.
  data.set("code60.factoryGlassBlur", "14");
  window.dispatchEvent(storage("code60.theme"));
  expect(current().blur).toBe(9);
  window.dispatchEvent(storage("code60.factoryGlassBlur"));
  expect(current()).toEqual({ transparency: 0, blur: 14, opacity: 42 });
  data.set("code60.factoryWallpaperTransparency", "60");
  window.dispatchEvent(storage(null));
  expect(current().transparency).toBe(60);

  if (typeof release === "function") release();
  window.dispatchEvent(storage("code60.factoryGlassBlur"));
  data.set("code60.factoryGlassBlur", "2");
  expect(current().blur).toBe(14);
});

it("follows nothing without a window", () => {
  vi.stubGlobal("window", undefined);
  useFactoryAppearance();
  expect(hooks.effect?.()).toBeUndefined();
});

type SliderProps = {
  labelText?: string;
  disabled?: boolean;
  onChange?(data: { value: number }): void;
};

function sliders(node: ReactNode): ReactElement<SliderProps>[] {
  if (Array.isArray(node)) return node.flatMap(sliders);
  if (!isValidElement<SliderProps & { children?: ReactNode }>(node)) return [];
  const own = typeof node.props.labelText === "string" ? [node] : [];
  return [...own, ...sliders(node.props.children)];
}

it("keeps what each slider is moved to", () => {
  hooks.wallpaper = "blob:wallpaper";
  const [transparency, blur, opacity] = sliders(FactoryAppearanceSetting());
  expect(transparency?.props.labelText).toBe("Background transparency");
  expect(transparency?.props.disabled).toBe(false);
  transparency?.props.onChange?.({ value: 45 });
  blur?.props.onChange?.({ value: 7 });
  expect(data.get("code60.factoryWallpaperTransparency")).toBe("45");
  opacity?.props.onChange?.({ value: 80 });
  expect(data.get("code60.factoryGlassBlur")).toBe("7");
  expect(data.get("code60.factoryGlassOpacity")).toBe("80");
});
