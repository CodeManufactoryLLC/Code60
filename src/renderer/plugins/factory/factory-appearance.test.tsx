import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  glassBlurDefault,
  glassOpacityDefault,
  parseAppearanceValue,
  readFactoryAppearance,
  saveGlassBlur,
  saveGlassOpacity,
  saveWallpaperTransparency,
  wallpaperTransparencyDefault,
} from "./factory-appearance.js";
import { FactoryAppearanceSetting } from "./factory-appearance-setting.js";

/** A private localStorage and window, so no test reads another's values. */
function fakeBrowser(refuse = false) {
  const data = new Map<string, string>();
  const events: { key: string; value: number }[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (refuse) throw new Error("Storage is off.");
      return data.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (refuse) throw new Error("Storage is off.");
      data.set(key, value);
    },
  });
  vi.stubGlobal("window", {
    dispatchEvent: (event: CustomEvent<{ key: string; value: number }>) => {
      events.push(event.detail);
      return true;
    },
  });
  return { data, events };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reads a saved value as a whole number in range, and anything else as the default", () => {
  expect(parseAppearanceValue(null, 3, 20)).toBe(3);
  expect(parseAppearanceValue("", 3, 20)).toBe(3);
  expect(parseAppearanceValue("soft", 3, 20)).toBe(3);
  expect(parseAppearanceValue("12", 3, 20)).toBe(12);
  expect(parseAppearanceValue("7.6", 3, 20)).toBe(8);
  expect(parseAppearanceValue("-4", 3, 20)).toBe(0);
  expect(parseAppearanceValue("400", 0, 100)).toBe(100);
});

it("starts with the wallpaper as it is and the glass's own blur", () => {
  fakeBrowser();
  expect(readFactoryAppearance()).toEqual({
    transparency: wallpaperTransparencyDefault,
    blur: glassBlurDefault,
    opacity: glassOpacityDefault,
  });
  expect(wallpaperTransparencyDefault).toBe(0);
  expect(glassBlurDefault).toBe(3);
  // The glass's tint before the setting existed.
  expect(glassOpacityDefault).toBe(42);
});

it("keeps each value in range and tells this window", () => {
  const { events } = fakeBrowser();
  saveWallpaperTransparency(140);
  saveGlassBlur(9.4);
  saveGlassOpacity(-5);
  expect(readFactoryAppearance()).toEqual({ transparency: 100, blur: 9, opacity: 0 });
  expect(events.map((event) => event.value)).toEqual([100, 9, 0]);
});

it("still tells this window when the browser will not keep the value", () => {
  const { events } = fakeBrowser(true);
  expect(readFactoryAppearance()).toEqual({ transparency: 0, blur: 3, opacity: 42 });
  saveGlassBlur(12);
  expect(events).toEqual([{ key: "code60.factoryGlassBlur", value: 12 }]);
});

it("offers its three sliders, with transparency off until a wallpaper is chosen", () => {
  fakeBrowser();
  const html = renderToStaticMarkup(createElement(FactoryAppearanceSetting));
  expect(html).toContain("Background transparency");
  expect(html).toContain("Choose a wallpaper to fade it into the theme&#x27;s background.");
  expect(html).toContain("Glass blur");
  const inputs = html.match(/<input[^>]*>/g) ?? [];
  const transparency = inputs.find((input) => input.includes("Background transparency, percent"));
  const blur = inputs.find((input) => input.includes("Glass blur, pixels"));
  expect(transparency).toMatch(/disabled=""/);
  expect(blur).not.toMatch(/disabled=""/);
  expect(blur).toMatch(/value="3"/);
  const opacity = inputs.find((input) => input.includes("Glass opacity, percent"));
  expect(opacity).toMatch(/value="42"/);
});
