import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  accentProperties,
  observeColorScheme,
  parseAccentColor,
  parseTheme,
  parseTokenVisionColors,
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

/**
 * Puts the saved appearance on the document before React renders, so its first frame already has
 * the saved theme, accent, text size and settings. The hooks below own them from then on.
 */
export function applySavedAppearance(
  storage: Pick<Storage, "getItem">,
  root: Pick<HTMLElement, "dataset"> & { style: Pick<CSSStyleDeclaration, "setProperty"> },
  systemDark: boolean,
): void {
  const theme = parseTheme(storage.getItem("code60.theme"));
  root.dataset.theme = theme;
  root.dataset.colorScheme = resolvedColorScheme(theme, systemDark);
  const accent = accentProperties(parseAccentColor(storage.getItem(accentKey)));
  for (const [name, value] of Object.entries(accent)) root.style.setProperty(name, value);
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
  const [accentColor, setSwatch] = useState(() =>
    parseAccentColor(localStorage.getItem(accentKey)),
  );
  const setAccentColor = (value: string) => {
    const color = parseAccentColor(value);
    localStorage.setItem(accentKey, color);
    setSwatch(color);
  };
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === accentKey || event.key === null)) {
        setSwatch(parseAccentColor(localStorage.getItem(accentKey)));
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useLayoutEffect(() => {
    for (const [name, value] of Object.entries(accentProperties(accentColor))) {
      document.documentElement.style.setProperty(name, value);
    }
  }, [accentColor]);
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
    );
  }, [theme]);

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
    accentColor,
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
