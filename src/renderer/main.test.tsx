import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applySavedAppearance, useAppPreferences } from "./app-preferences.js";
import { palettes } from "./appearance.js";

const rendered = vi.hoisted(() => ({ roots: [] as Array<Record<string, string | undefined>> }));
vi.mock("react-dom/client", () => ({
  createRoot: () => ({
    render: () => {
      const page = (globalThis as unknown as { document: Document }).document.documentElement;
      rendered.roots.push({
        ...page.dataset,
        fontSize: page.style.getPropertyValue("font-size"),
        accent: page.style.getPropertyValue("--code60-accent"),
      });
    },
  }),
}));
vi.mock("./browser-app.js", () => ({ BrowserApp: () => null }));
vi.mock("./agent-activity.js", () => ({ watchSpotlights: () => () => {} }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  rendered.roots.length = 0;
});

/** A document root that keeps attributes, classes and style properties like the browser's. */
function pageRoot() {
  const properties = new Map<string, string>();
  return {
    dataset: {} as DOMStringMap,
    classList: new Set<string>(),
    style: {
      setProperty: (name: string, value: string) => properties.set(name, value),
      getPropertyValue: (name: string) => properties.get(name) ?? "",
    },
  };
}

function storage(entries: Record<string, string>) {
  return { getItem: (key: string) => entries[key] ?? null };
}

describe("startup", () => {
  it("applies the saved appearance, then renders once the startup fonts settle", async () => {
    const page = pageRoot();
    let fontsLoaded = () => {};
    const fonts = new Promise<void>((resolve) => {
      fontsLoaded = resolve;
    });
    vi.stubGlobal("document", {
      documentElement: page,
      getElementById: () => ({}),
      fonts: { load: () => fonts },
    });
    vi.stubGlobal("window", { navigator: {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.stubGlobal(
      "localStorage",
      storage({
        "code60.theme": "dark",
        "code60.accentColor": "#a00b89",
        "code60.textStyles": JSON.stringify({ normalText: { size: 15 } }),
      }),
    );
    await import("./main.js");
    expect(page.classList.has("carbon-app")).toBe(true);
    expect(page.dataset.colorScheme).toBe("dark");
    expect(rendered.roots).toEqual([]);
    fontsLoaded();
    await vi.waitFor(() => expect(rendered.roots).toHaveLength(1));
    expect(rendered.roots[0]).toMatchObject({
      theme: "dark",
      colorScheme: "dark",
      fontSize: "15px",
      accent: "#a00b89",
    });
  });
  it.each([
    ["no font loading", undefined],
    [
      "a font load that throws",
      {
        load: () => {
          throw new Error("font loading failed");
        },
      },
    ],
  ])("renders straight away with %s", async (_case, fonts) => {
    vi.stubGlobal("document", {
      documentElement: pageRoot(),
      getElementById: () => ({}),
      fonts,
    });
    vi.stubGlobal("window", { navigator: {} });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("localStorage", storage({}));
    vi.useFakeTimers();
    try {
      await import("./main.js");
      // Settles pending promises only: the clock stays short of the font wait's limit.
      await vi.advanceTimersByTimeAsync(0);
      expect(rendered.roots).toHaveLength(1);
      expect(rendered.roots[0]).toMatchObject({ theme: "system", colorScheme: "dark" });
    } finally {
      vi.useRealTimers();
    }
  });
});

type Preferences = ReturnType<typeof useAppPreferences>;

function PreferenceReader({ read }: { read: (value: Preferences) => void }) {
  read(useAppPreferences());
  return null;
}

describe("saved appearance", () => {
  it("saves just the requested mode and keeps custom accents until reset", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    let dark = false;
    vi.stubGlobal("window", { matchMedia: () => ({ matches: dark }) });
    // Mount fresh readers to check what a subsequent window actually restores.
    function mount() {
      let result: Preferences | undefined;
      renderToStaticMarkup(
        <PreferenceReader
          read={(value) => {
            result = value;
          }}
        />,
      );
      if (!result) throw new Error("Missing preferences");
      return result;
    }
    const light = mount();
    light.setPalette("dark", palettes.dark[2]);
    expect(mount().accentColor).toBe("#525252");
    light.setPalette("light", palettes.light[1]);
    expect(mount().accentColor).toBe("#984623");
    dark = true;
    expect(mount().accentColor).toBe("#006861");
    mount().setAccentColor("#813051");
    expect(mount().hasCustomAccent).toBe(true);
    dark = false;
    expect(mount().accentColor).toBe("#813051");
    mount().setAccentColor(null);
    expect(mount().accentColor).toBe("#984623");
    expect(mount().hasCustomAccent).toBe(false);
    expect(mount().paletteChoices).toEqual({ light: palettes.light[1], dark: palettes.dark[2] });
  });
  it("resolves System from the operating system and keeps Light explicit", () => {
    for (const [theme, systemDark, scheme] of [
      ["system", true, "dark"],
      ["system", false, "light"],
      ["light", true, "light"],
    ] as const) {
      const page = pageRoot();
      applySavedAppearance(storage({ "code60.theme": theme }), page, systemDark);
      expect(page.dataset).toMatchObject({ theme, colorScheme: scheme });
    }
  });
  it("restores the active palette and ignores invalid choices independently", () => {
    const page = pageRoot();
    const saved = storage({
      "code60.palette.v1.light": "unknown",
      "code60.palette.v1.dark": "fjord",
      "code60.accentColor": "invalid",
    });
    applySavedAppearance(saved, page, true);
    expect(page.dataset.palette).toBe("fjord");
    expect(page.style.getPropertyValue("--code60-accent")).toBe("#006861");
    applySavedAppearance(saved, page, false);
    expect(page.dataset.palette).toBe("code60");
    expect(page.style.getPropertyValue("--code60-accent")).toBe("#525252");
  });

  it("applies the TokenVision and signal settings, leaving unset sizes and colors alone", () => {
    const page = pageRoot();
    applySavedAppearance(
      storage({
        "code60.tokenVision": "on",
        "code60.tokenVisionColors": JSON.stringify({ dark: "#123456" }),
        "code60.signals": "on",
      }),
      page,
      false,
    );
    expect(page.dataset).toEqual({
      theme: "system",
      colorScheme: "light",
      palette: "code60",
      tokenVision: "on",
      signals: "on",
    });
    expect(page.style.getPropertyValue("--token-vision-dark")).toBe("#123456");
    expect(page.style.getPropertyValue("--token-vision-light")).toBe("");
    expect(page.style.getPropertyValue("font-size")).toBe("");
    expect(page.style.getPropertyValue("--code60-accent")).toBe("#525252");
  });
});
