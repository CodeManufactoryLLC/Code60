export type Theme = "light" | "dark" | "system";
export function parseTheme(value: string | null): Theme {
  if (value === "paper") return "light";
  return value === "light" || value === "dark" ? value : "system";
}

/** Quiet by default: grayscale app accent (Code60 Brand Guide, Edition 02). */
export const defaultAccentColor = "#525252";

// Palette ids are persisted per scheme. The corresponding Carbon roles and previews
// live in carbon/_palettes.scss. Code60 inherits the unmodified application tokens.
const sharedPalettes = [
  { id: "code60", label: "Code60", accent: defaultAccentColor },
  { id: "dune", label: "Dune", accent: "#984623" },
  { id: "fjord", label: "Fjord", accent: "#006861" },
] as const;
export const palettes = {
  light: [
    ...sharedPalettes,
    { id: "sunday-times", label: "Sunday Times", accent: "#942839" },
    { id: "green-copper", label: "Green Copper Light", accent: "#12675b" },
    { id: "kiro", label: "Kiro-esque Light", accent: "#7138cc" },
    { id: "nord", label: "Nord Light", accent: "#43678e" },
    { id: "solarized", label: "Solarized Light", accent: "#1672a8" },
    { id: "tokyo-night", label: "Tokyo Night Light", accent: "#3760bf" },
    { id: "catppuccin", label: "Catppuccin Light", accent: "#8839ef" },
    { id: "gruvbox", label: "Gruvbox Light", accent: "#af3a03" },
    { id: "claude", label: "Claude-esque Light", accent: "#c96442" },
    { id: "notion", label: "Notion-esque Light", accent: "#2383e2" },
    { id: "chatgpt", label: "ChatGPT-esque Light", accent: "#10a37f" },
    { id: "opencode", label: "OpenCode-esque Light", accent: "#3b7dd8" },
    { id: "factory", label: "Factory-esque Light", accent: "#e95117" },
  ],
  dark: [
    ...sharedPalettes,
    { id: "midnight", label: "Midnight", accent: "#83a9ff" },
    { id: "green-copper", label: "Green Copper Dark", accent: "#57c5ac" },
    { id: "kiro", label: "Kiro-esque Dark", accent: "#b080ff" },
    { id: "nord", label: "Nord Dark", accent: "#88c0d0" },
    { id: "solarized", label: "Solarized Dark", accent: "#2aa198" },
    { id: "tokyo-night", label: "Tokyo Night Dark", accent: "#7aa2f7" },
    { id: "catppuccin", label: "Catppuccin Dark", accent: "#cba6f7" },
    { id: "gruvbox", label: "Gruvbox Dark", accent: "#fe8019" },
    { id: "claude", label: "Claude-esque Dark", accent: "#d97757" },
    { id: "notion", label: "Notion-esque Dark", accent: "#529cca" },
    { id: "chatgpt", label: "ChatGPT-esque Dark", accent: "#19c37d" },
    { id: "opencode", label: "OpenCode-esque Dark", accent: "#fab283" },
    { id: "factory", label: "Factory-esque Dark", accent: "#f05219" },
  ],
} as const;
export type ColorScheme = keyof typeof palettes;
export type Palette = (typeof palettes)[ColorScheme][number];
export type PaletteChoices = Record<ColorScheme, Palette>;

export function paletteKey(scheme: ColorScheme) {
  return `code60.palette.v1.${scheme}`;
}

export function readPalettes(storage: Pick<Storage, "getItem">): PaletteChoices {
  const read = (scheme: ColorScheme) => {
    const id = storage.getItem(paletteKey(scheme));
    return palettes[scheme].find((palette) => palette.id === id) ?? sharedPalettes[0];
  };
  return { light: read("light"), dark: read("dark") };
}

export function parseAccentColor(
  value: string | null,
  fallback: string | null = defaultAccentColor,
): string | null {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

/**
 * Luminance bounds of the two accent shades. Ink carries light labels and is text on light
 * surfaces: no lighter than 0.13 (4.5:1 against white), no darker than 0.084, the default
 * accent's own luminance, so off-white labels on it and on its pressed fill stay under APCA
 * Lc 90. Bright is text on dark surfaces: no darker than 0.45 (4.5:1), no lighter than 0.7,
 * which keeps it under 15:1 and Lc 90.
 */
const inkLuminance = { min: 0.084, max: 0.13 };
const brightLuminance = { min: 0.45, max: 0.7 };

/** Keep the chosen hue readable on Carbon's light and dark layers. Mix in linear sRGB. */
export function accentProperties(color: string): Record<string, string> {
  const linear = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const [red = 0, green = 0, blue = 0] = linear;
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  function shade(target: number, endpoint: number) {
    const fraction = (target - luminance) / (endpoint - luminance);
    return (
      "#" +
      linear
        .map((channel) => {
          const mixed = channel + (endpoint - channel) * fraction;
          const srgb = mixed <= 0.0031308 ? 12.92 * mixed : 1.055 * mixed ** (1 / 2.4) - 0.055;
          return Math.round(srgb * 255)
            .toString(16)
            .padStart(2, "0");
        })
        .join("")
    );
  }
  return {
    "--code60-accent": color,
    "--code60-accent-ink":
      luminance > inkLuminance.max
        ? shade(inkLuminance.max, 0)
        : luminance < inkLuminance.min
          ? shade(inkLuminance.min, 1)
          : color,
    "--code60-accent-bright":
      luminance < brightLuminance.min
        ? shade(brightLuminance.min, 1)
        : luminance > brightLuminance.max
          ? shade(brightLuminance.max, 0)
          : color,
  };
}

export interface TokenVisionColors {
  light: string | null;
  dark: string | null;
}

/** The saved TokenVision text color for each color scheme; null means the theme-color shade. */
export function parseTokenVisionColors(raw: string | null): TokenVisionColors {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    const color = (entry: unknown) =>
      typeof entry === "string" && /^#[0-9a-f]{6}$/i.test(entry) ? entry.toLowerCase() : null;
    return { light: color(record.light), dark: color(record.dark) };
  } catch {
    return { light: null, dark: null };
  }
}

export interface SidebarAppearance {
  opacity: number;
  blur: number;
}
const sidebarPercentageLimit = 100;
export const defaultSidebarAppearance: Readonly<SidebarAppearance> = Object.freeze({
  opacity: 100,
  blur: 0,
});

export function parseSidebarAppearance(raw: string | null): SidebarAppearance {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (!value || typeof value !== "object" || Array.isArray(value))
      return defaultSidebarAppearance;
    const record = value as Record<string, unknown>;
    const bounded = (key: keyof SidebarAppearance) => {
      const number = record[key];
      return typeof number === "number" && Number.isFinite(number)
        ? Math.round(Math.max(0, Math.min(sidebarPercentageLimit, number)))
        : defaultSidebarAppearance[key];
    };
    return { opacity: bounded("opacity"), blur: bounded("blur") };
  } catch {
    return defaultSidebarAppearance;
  }
}

export function sidebarAppearanceProperties(appearance: SidebarAppearance): Record<string, string> {
  return {
    "--window-background-opacity": `${appearance.opacity}%`,
  };
}

/** The scheme a theme shows: System follows the operating system's dark setting. */
export function resolvedColorScheme(theme: Theme, systemDark: boolean): ColorScheme {
  return theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";
}

/** The selected preference and resolved scheme have distinct, single owners. */
export function observeColorScheme(
  theme: Theme,
  root: Pick<HTMLElement, "dataset">,
  system: Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">,
  onScheme?: (scheme: ColorScheme) => void,
) {
  root.dataset.theme = theme;
  const update = () => {
    const scheme = resolvedColorScheme(theme, system.matches);
    root.dataset.colorScheme = scheme;
    onScheme?.(scheme);
  };
  update();
  if (theme === "system") system.addEventListener("change", update);
  return () => {
    if (theme === "system") system.removeEventListener("change", update);
  };
}
const appearanceKeys = [
  "textStyles",
  "typeface",
  "theme",
  "tableLines",
  "rowDensity",
  "fitColumns",
  "signals",
  "gridCharts",
];
/** Reset every appearance setting once for the current theme, leaving other data intact. */
export function migrateAppearance(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): void {
  if (storage.getItem("code60.appearanceVersion") === "theme-4") return;
  for (const key of appearanceKeys) storage.removeItem(`code60.${key}`);
  for (const table of ["sessions", "messages", "configurations", "worktrees", "polling"])
    storage.removeItem(`code60.tableView.v1:${table}`);
  storage.setItem("code60.appearanceVersion", "theme-4");
}
