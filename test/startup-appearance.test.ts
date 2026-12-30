import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  paletteKey,
  palettes,
  parseTheme,
  resolvedColorScheme,
} from "../src/renderer/appearance.js";

// The page-head script runs before the renderer bundle, so it is plain JavaScript read and run
// here; renderer tests may not import Node.js (test/boundaries.test.ts).
describe("startup appearance script", () => {
  const script = readFileSync(
    new URL("../src/renderer/public/startup-appearance.js", import.meta.url),
    "utf8",
  );
  /** Runs the page-head script the way the browser does, with a saved theme and system setting. */
  function run(
    saved: string | null | Error,
    systemDark: boolean | Error,
    root = { dataset: {} as DOMStringMap, classList: new Set<string>() },
    choices: Record<string, string> = {},
  ) {
    runInNewContext(script, {
      document: { documentElement: root },
      localStorage: {
        getItem: (key: string) => {
          if (saved instanceof Error) throw saved;
          return key === "code60.theme" ? saved : (choices[key] ?? null);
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
          palette: "code60",
          colorScheme: resolvedColorScheme(theme, systemDark),
        });
        expect(root.classList.has("carbon-app")).toBe(true);
      }
  });
  it("selects the same palette as the renderer for each resolved scheme", () => {
    for (const palette of palettes) {
      const choices = {
        [paletteKey("light")]: palette.id,
        [paletteKey("dark")]: "fjord",
      };
      expect(run("system", false, undefined, choices).dataset.palette).toBe(palette.id);
      expect(run("system", true, undefined, choices).dataset.palette).toBe("fjord");
      expect(run("paper", true, undefined, choices).dataset.palette).toBe(palette.id);
    }
    expect(run("dark", false, undefined, { [paletteKey("dark")]: "unknown" }).dataset.palette).toBe(
      "code60",
    );
  });
  it("follows the system when storage cannot be read", () => {
    expect(run(new Error("denied"), true).dataset).toEqual({
      theme: "system",
      colorScheme: "dark",
    });
  });
  it("falls back to System and keeps its class when the system setting cannot be read", () => {
    const root = run("dark", new Error("no media queries"));
    expect(root.dataset).toEqual({ theme: "system", colorScheme: "light", palette: "code60" });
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
