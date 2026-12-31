import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  accentProperties,
  type ColorScheme,
  observeColorScheme,
  type Palette,
  paletteKey,
  parseAccentColor,
  parseTheme,
  parseTokenVisionColors,
  readPalettes,
  resolvedColorScheme,
  type Theme,
  type TokenVisionColors,
} from "./appearance.js";
import {
  parseFitColumns,
  parseRowDensity,
  parseTableLines,
  type RowDensity,
  type TableLines,
} from "./table-preferences.js";
import { parseChartTick } from "./ticker.js";
import { defaultTextStyles, parseTextStyles, type TextStyles } from "./typography.js";

const accentKey = "code60.accentColor";

type AppearanceRoot = Pick<HTMLElement, "dataset"> & {
  style: Pick<CSSStyleDeclaration, "setProperty">;
};

function applyPalette(root: AppearanceRoot, palette: Palette, accent: string) {
  root.dataset.palette = palette.id;
  for (const [name, value] of Object.entries(accentProperties(accent))) {
    root.style.setProperty(name, value);
  }
}

function savedAccent(storage: Pick<Storage, "getItem">) {
  return parseAccentColor(storage.getItem(accentKey), null);
}

/**
 * Puts the saved appearance on the document before React renders, so its first frame already has
 * the saved theme, accent, text size and settings. The hooks below own them from then on.
 */
export function applySavedAppearance(
  storage: Pick<Storage, "getItem">,
  root: AppearanceRoot,
  systemDark: boolean,
): void {
  const theme = parseTheme(storage.getItem("code60.theme"));
  root.dataset.theme = theme;
  const scheme = resolvedColorScheme(theme, systemDark);
  const palette = readPalettes(storage)[scheme];
  root.dataset.colorScheme = scheme;
  applyPalette(root, palette, savedAccent(storage) ?? palette.accent);
  const size = parseTextStyles(storage.getItem("code60.textStyles")).normalText.size;
  if (size) root.style.setProperty("font-size", `${size}px`);
  const colors = parseTokenVisionColors(storage.getItem("code60.tokenVisionColors"));
  for (const mode of ["light", "dark"] as const) {
    const color = colors[mode];
    if (color) root.style.setProperty(`--token-vision-${mode}`, color);
  }
  root.dataset.tokenVision = storage.getItem("code60.tokenVision") === "on" ? "on" : "off";
  root.dataset.signals = storage.getItem("code60.signals") === "on" ? "on" : "off";
}

export function useAppPreferences() {
  const [theme, setTheme] = useState<Theme>(() => parseTheme(localStorage.getItem("code60.theme")));
  const [scheme, setScheme] = useState(() =>
    resolvedColorScheme(theme, window.matchMedia("(prefers-color-scheme: dark)").matches),
  );
  const [paletteChoices, setChoices] = useState(() => readPalettes(localStorage));
  const setPalette = (mode: ColorScheme, palette: Palette) => {
    localStorage.setItem(paletteKey(mode), palette.id);
    setChoices((current) => ({ ...current, [mode]: palette }));
  };
  // An explicit accent overrides both palettes. Reset restores their own accents.
  const [swatch, setSwatch] = useState(() => savedAccent(localStorage));
  const setAccentColor = (color: string | null) => {
    if (color === null) localStorage.removeItem(accentKey);
    else localStorage.setItem(accentKey, color);
    setSwatch(color);
  };
  const palette = paletteChoices[scheme];
  const accentColor = swatch ?? palette.accent;
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      if (event.key === accentKey || event.key === null) setSwatch(savedAccent(localStorage));
      if (
        event.key === paletteKey("light") ||
        event.key === paletteKey("dark") ||
        event.key === null
      )
        setChoices(readPalettes(localStorage));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const [storedText, setStoredText] = useState<TextStyles>(() =>
    parseTextStyles(localStorage.getItem("code60.textStyles")),
  );
  const textStyles = useMemo(
    () => ({ ...defaultTextStyles, normalText: { size: storedText.normalText.size } }),
    [storedText.normalText.size],
  );
  const setTextStyles = (next: TextStyles) => {
    const saved = {
      ...storedText,
      normalText: { ...storedText.normalText, size: next.normalText.size },
    };
    localStorage.setItem("code60.textStyles", JSON.stringify(saved));
    setStoredText(saved);
  };
  const [tokenVision, setTokenVision] = useState(
    () => localStorage.getItem("code60.tokenVision") === "on",
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.tokenVision = tokenVision ? "on" : "off";
    localStorage.setItem("code60.tokenVision", tokenVision ? "on" : "off");
  }, [tokenVision]);
  const [tokenVisionColors, setTokenVisionColors] = useState<TokenVisionColors>(() =>
    parseTokenVisionColors(localStorage.getItem("code60.tokenVisionColors")),
  );
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    for (const mode of ["light", "dark"] as const) {
      const color = tokenVisionColors[mode];
      if (color) root.setProperty(`--token-vision-${mode}`, color);
      else root.removeProperty(`--token-vision-${mode}`);
    }
    localStorage.setItem("code60.tokenVisionColors", JSON.stringify(tokenVisionColors));
  }, [tokenVisionColors]);
  const setTokenVisionColor = (mode: "light" | "dark", color: string | null) =>
    setTokenVisionColors((current) => ({ ...current, [mode]: color }));
  const [signals, setSignals] = useState(() => localStorage.getItem("code60.signals") === "on");
  const [charts, setCharts] = useState(() => localStorage.getItem("code60.gridCharts") !== "off");
  const [lines, setLines] = useState<TableLines>(() =>
    parseTableLines(localStorage.getItem("code60.tableLines")),
  );
  const [fit, setFit] = useState(() => parseFitColumns(localStorage.getItem("code60.fitColumns")));
  const [density, setDensity] = useState<RowDensity>(() =>
    parseRowDensity(localStorage.getItem("code60.rowDensity")),
  );
  const [chartTickMs, setChartTickMs] = useState(() =>
    parseChartTick(localStorage.getItem("code60.chartTickMs")),
  );
  useEffect(() => {
    localStorage.setItem("code60.chartTickMs", String(chartTickMs));
  }, [chartTickMs]);
  useLayoutEffect(() => {
    localStorage.setItem("code60.theme", theme);
    return observeColorScheme(
      theme,
      document.documentElement,
      window.matchMedia("(prefers-color-scheme: dark)"),
      setScheme,
    );
  }, [theme]);
  useLayoutEffect(() => {
    applyPalette(document.documentElement, palette, accentColor);
  }, [palette, accentColor]);

  useLayoutEffect(() => {
    document.documentElement.style.fontSize = storedText.normalText.size
      ? `${storedText.normalText.size}px`
      : "";
  }, [storedText.normalText.size]);

  useLayoutEffect(() => {
    document.documentElement.dataset.signals = signals ? "on" : "off";
    localStorage.setItem("code60.signals", signals ? "on" : "off");
  }, [signals]);

  useEffect(() => {
    localStorage.setItem("code60.gridCharts", charts ? "on" : "off");
  }, [charts]);

  useEffect(() => {
    localStorage.setItem("code60.tableLines", JSON.stringify(lines));
  }, [lines]);

  useEffect(() => {
    localStorage.setItem("code60.rowDensity", density);
  }, [density]);

  useEffect(() => {
    localStorage.setItem("code60.fitColumns", String(fit));
  }, [fit]);

  return {
    theme,
    setTheme,
    paletteChoices,
    setPalette,
    accentColor,
    hasCustomAccent: swatch !== null,
    setAccentColor,
    textStyles,
    setTextStyles,
    tokenVision,
    setTokenVision,
    tokenVisionColors,
    setTokenVisionColor,
    signals,
    setSignals,
    charts,
    setCharts,
    lines,
    setLines,
    fit,
    setFit,
    density,
    setDensity,
    chartTickMs,
    setChartTickMs,
  };
}
