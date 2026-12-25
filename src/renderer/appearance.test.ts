import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  accentProperties,
  defaultAccentColor,
  defaultSidebarAppearance,
  observeColorScheme,
  parseAccentColor,
  parseSidebarAppearance,
  parseTheme,
  parseTokenVisionColors,
  resolvedColorScheme,
  sidebarAppearanceProperties,
} from "./appearance.js";

describe("accent color", () => {
  it("restores a valid swatch and falls back to verdigris for invalid storage", () => {
    expect(parseAccentColor("#A00B89")).toBe("#a00b89");
    for (const invalid of [null, "blue", "#bad", "#12345678", "var(--primary)"]) {
      expect(parseAccentColor(invalid)).toBe(defaultAccentColor);
    }
  });
  it("preserves the swatch and supplies readable light and dark variants", () => {
    expect(accentProperties("#ffffff")).toMatchObject({
      "--code60-accent-ink": "#656565",
      "--code60-accent-bright": "#ffffff",
    });
    expect(accentProperties("#000000")).toMatchObject({
      "--code60-accent-ink": "#000000",
      "--code60-accent-bright": "#b3b3b3",
    });
  });
});

describe("saved background appearance (legacy storage)", () => {
  it.each([null, "broken", "null", "[]", "42", '"opacity"'])(
    "uses readable defaults for invalid stored data: %s",
    (raw) => expect(parseSidebarAppearance(raw)).toEqual(defaultSidebarAppearance),
  );
  it("restores valid values, bounds both limits and rejects nonnumeric fields", () => {
    expect(parseSidebarAppearance('{"opacity":35,"blur":12}')).toEqual({ opacity: 35, blur: 12 });
    expect(parseSidebarAppearance('{"opacity":-20,"blur":180}')).toEqual({ opacity: 0, blur: 100 });
    expect(parseSidebarAppearance('{"opacity":200,"blur":-1}')).toEqual({ opacity: 100, blur: 0 });
    expect(parseSidebarAppearance('{"opacity":"0","blur":null}')).toEqual(defaultSidebarAppearance);
    expect(parseSidebarAppearance('{"opacity":51.5,"blur":1e999}')).toEqual({
      opacity: 52,
      blur: 0,
    });
    expect(sidebarAppearanceProperties({ opacity: 35, blur: 12 })).toEqual({
      "--window-background-opacity": "35%",
    });
  });
});

function media(matches: boolean) {
  const events = new EventTarget();
  return {
    matches,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    change(dark: boolean) {
      this.matches = dark;
      events.dispatchEvent(new Event("change"));
    },
  };
}
describe("resolved appearance lifecycle", () => {
  it("retains System while following live changes, and detaches on disposal", () => {
    const system = media(true);
    const root = { dataset: {} as DOMStringMap };
    const off = observeColorScheme("system", root, system);
    expect(root.dataset).toEqual({ theme: "system", colorScheme: "dark" });
    system.change(false);
    expect(root.dataset).toEqual({ theme: "system", colorScheme: "light" });
    off();
    system.change(true);
    expect(root.dataset.colorScheme).toBe("light");
  });
  it("uses explicit appearance regardless of system changes and migrates Paper to Light", () => {
    const root = { dataset: {} as DOMStringMap };
    const system = media(true);
    const off = observeColorScheme(parseTheme("paper"), root, system);
    system.change(false);
    expect(root.dataset).toEqual({ theme: "light", colorScheme: "light" });
    off();
    observeColorScheme("dark", root, system)();
    expect(root.dataset).toEqual({ theme: "dark", colorScheme: "dark" });
  });
});

describe("TokenVision colors", () => {
  it("keeps a valid color per color scheme and drops anything else", () => {
    expect(parseTokenVisionColors('{"light":"#FF8800","dark":"#00AAFF"}')).toEqual({
      light: "#ff8800",
      dark: "#00aaff",
    });
    expect(parseTokenVisionColors('{"light":"red","dark":5}')).toEqual({
      light: null,
      dark: null,
    });
    for (const raw of [null, "", "nope", "[]", "3"])
      expect(parseTokenVisionColors(raw)).toEqual({ light: null, dark: null });
  });
});

describe("startup appearance script", () => {
  const script = readFileSync(new URL("./public/startup-appearance.js", import.meta.url), "utf8");
  /** Runs the page-head script the way the browser does, with a saved theme and system setting. */
  function run(
    saved: string | null | Error,
    systemDark: boolean | Error,
    root = { dataset: {} as DOMStringMap, classList: new Set<string>() },
  ) {
    runInNewContext(script, {
      document: { documentElement: root },
      localStorage: {
        getItem: () => {
          if (saved instanceof Error) throw saved;
          return saved;
        },
      },
      matchMedia: () => {
        if (systemDark instanceof Error) throw systemDark;
        return { matches: systemDark };
      },
    });
    return root;
  }
  it("sets the same theme and scheme as the app before the first paint", () => {
    for (const saved of [null, "light", "dark", "system", "paper", "sepia"])
      for (const systemDark of [false, true]) {
        const theme = parseTheme(saved);
        const root = run(saved, systemDark);
        expect(root.dataset).toEqual({
          theme,
          colorScheme: resolvedColorScheme(theme, systemDark),
        });
        expect(root.classList.has("carbon-app")).toBe(true);
      }
  });
  it("follows the system when storage cannot be read", () => {
    expect(run(new Error("denied"), true).dataset).toEqual({
      theme: "system",
      colorScheme: "dark",
    });
  });
  it("falls back to System and keeps its class when the system setting cannot be read", () => {
    const root = run("dark", new Error("no media queries"));
    expect(root.dataset).toEqual({ theme: "system", colorScheme: "light" });
    expect(root.classList.has("carbon-app")).toBe(true);
  });
  it("still adds its class when the page attributes cannot be written", () => {
    const classList = new Set<string>();
    const root = {
      get dataset(): DOMStringMap {
        throw new Error("no dataset");
      },
      classList,
    };
    expect(() => run("dark", true, root)).not.toThrow();
    expect(classList.has("carbon-app")).toBe(true);
  });
});
